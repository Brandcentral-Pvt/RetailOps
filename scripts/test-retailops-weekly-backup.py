"""Exercise the delete gate on disposable files; never contact SQL or Drive."""
from contextlib import ExitStack
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location('backup', Path(__file__).with_name('retailops-weekly-backup.py'))
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class CleanupGate(unittest.TestCase):
    def test_cleanup_requires_verified_sql_exact_remote_and_unchanged_local_file(self):
        for case in ('success', 'verify-only', 'sql-failure', 'upload-failure', 'missing',
                     'duplicate', 'wrong-size', 'wrong-hash', 'replaced-local-file'):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as directory, ExitStack() as s:
                path = Path(directory) / 'retailops_full_20261210T035808Z.bak'
                payload = b'full backup fixture'
                path.write_bytes(payload)
                other = Path(directory) / 'other.bak'
                other.write_bytes(b'untouched')
                uploaded = []

                def remote(operation, *args, **kwargs):
                    if operation == 'copyto':
                        uploaded.append(args[0])
                        if case == 'upload-failure':
                            raise RuntimeError('upload failed')
                        return ''
                    self.assertEqual(operation, 'lsjson')
                    entry = {'Name':path.name, 'IsDir':False, 'ID':'remote-id', 'Size':len(payload),
                             'Hashes':{'sha256':hashlib.sha256(payload).hexdigest()}}
                    if case == 'wrong-size': entry['Size'] += 1
                    if case == 'wrong-hash': entry['Hashes'].clear()
                    if case == 'replaced-local-file':
                        path.unlink()
                        path.write_bytes(b'another backup')
                    return json.dumps([entry] * {'missing':0, 'duplicate':2}.get(case, 1))

                s.enter_context(patch.object(backup, 'rclone', remote))
                s.enter_context(patch.object(backup, 'upload_with_progress', lambda p,f,report: remote('copyto', str(p))))
                s.enter_context(patch.object(backup, 'log'))
                s.enter_context(patch.object(backup, 'verify_sql', side_effect=RuntimeError('invalid SQL backup') if case == 'sql-failure' else None))
                if case in ('success', 'verify-only'):
                    backup.transfer(path, 'folder-id', verify_only=case == 'verify-only')
                else:
                    with self.assertRaises(RuntimeError):
                        backup.transfer(path, 'folder-id')
                self.assertEqual(path.exists(), case != 'success')
                self.assertEqual(uploaded, [] if case in ('verify-only', 'sql-failure') else [str(path)])
                self.assertEqual(other.read_bytes(), b'untouched')

    def test_failed_upload_records_stage_and_progress_without_provider_output(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(backup, 'MONITOR', Path(directory)):
            with self.assertRaises(RuntimeError):
                with backup.RunMonitor('scheduled', 'retailops_full_20261210T035808Z.bak') as monitor:
                    monitor.update(stage='upload', bytes=100, uploadedBytes=25)
                    live = json.loads(monitor.path.read_text())
                    self.assertEqual((live['status'],live['uploadedBytes']), ('running',25))
                    raise RuntimeError('private provider diagnostic')
            saved = json.loads(monitor.path.read_text())
            self.assertEqual((saved['status'], saved['stage'], saved['failure']), ('failed','upload','stage_failed'))
            self.assertIn('endedAt', saved)
            self.assertNotIn('private provider diagnostic', str(saved))


if __name__ == '__main__':
    unittest.main()
