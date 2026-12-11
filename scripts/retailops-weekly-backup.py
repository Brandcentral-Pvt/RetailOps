#!/usr/bin/python3
"""Host cron entry point: verified full SQL Server backup to the configured Drive."""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import syslog
import tempfile
import threading
from uuid import uuid4


CONTAINER = 'retailops-sqlserver'
SQL_DIR = '/var/opt/mssql/backup'
DRIVE = 'Developer:'
FOLDER = 'RetailOps-Backups'
GIB = 1024 ** 3
NAME = re.compile(r'retailops_full_\d{8}T\d{6}Z(?:_[0-9a-f]{12})?\.bak')
MONITOR = Path('/var/lib/retailops-backup-monitor')


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def snapshot(path, data):
    # Root writes outside the web root. Readers always see a complete snapshot.
    path.parent.mkdir(mode=0o750, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as f:
            os.fchmod(f.fileno(), 0o640)
            json.dump(data, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


class RunMonitor:
    def __init__(self, trigger, name):
        self.path = MONITOR / f'run-{uuid4().hex}.json'
        self.record = dict(trigger=trigger, file=name, startedAt=now(), status='running', stage='lock')
        self.lock = threading.Lock()
        self.stop = threading.Event()

    def update(self, **fields):
        with self.lock:
            self.record.update(fields, updatedAt=now())
            try:
                snapshot(self.path, self.record)
            except OSError as exc:
                # An unavailable dashboard must not prevent the backup/verification.
                syslog.syslog(syslog.LOG_ERR, f'Backup telemetry write failed (errno {exc.errno})')

    def __enter__(self):
        self.update()
        def heartbeat():
            while not self.stop.wait(15):
                self.update()
        self.thread = threading.Thread(target=heartbeat, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, kind, exc, tb):
        self.stop.set()
        self.thread.join()
        # Never expose subprocess argv, SQL, credentials or raw provider responses.
        reason = ('already_running' if isinstance(exc, BlockingIOError) else
                  'timeout' if isinstance(exc, subprocess.TimeoutExpired) else 'stage_failed')
        safe_reasons = {'Drive size or SHA-256 verification failed':'drive_mismatch',
                        'Drive folder missing, ambiguous or changed':'drive_folder_changed',
                        'Insufficient local headroom for a new full backup':'disk_space',
                        'Insufficient Drive headroom':'drive_space', 'Drive transfer failed':'transfer_failed',
                        'Unexpected SQL backup header':'sql_header', 'Local backup changed; refusing cleanup':'file_changed'}
        self.update(status='failed' if exc else 'succeeded', endedAt=now(),
                    failure=safe_reasons.get(str(exc), reason) if exc else None)


def refresh_monitor(folder_id):
    with open('/run/retailops-backup-inventory.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        probe(folder_id)


def probe(folder_id):
    path = MONITOR / 'host.json'
    state = json.loads(path.read_text()) if path.exists() else {'trackingSince': now()}
    state.update(checkedAt=now(), cronActive=False, scheduleInstalled=False)
    expected = f'0 2 * * 0 /usr/local/sbin/retailops-weekly-backup --drive-folder-id {folder_id} --scheduled >> /var/log/retailops-backup.log 2>&1'
    try:
        state['cronActive'] = output('/usr/bin/systemctl', 'is-active', 'cron') == 'active'
        state['scheduleInstalled'] = expected in output('/usr/bin/crontab', '-l').splitlines()
        entries = json.loads(rclone('lsjson', '--files-only', '--max-depth', '1', '--include', '*.bak',
                                    '--drive-root-folder-id', folder_id, DRIVE))
        files = sorted(({'name':x['Name'], 'bytes':x['Size'], 'modifiedAt':x['ModTime']} for x in entries
                        if not x['IsDir'] and x['Name'].lower().startswith('retailops_') and x['Name'].lower().endswith('.bak')),
                       key=lambda x:x['modifiedAt'], reverse=True)
        state.update(driveCount=len(files), driveFiles=files[:20], driveCheckedAt=now(), probeOk=True)
    except Exception:
        state['probeOk'] = False  # Preserve the last good inventory and its timestamp.
        raise
    finally:
        snapshot(path, state)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def log(message):
    print(datetime.now(timezone.utc).isoformat(timespec='seconds'), message, flush=True)


def output(*args, timeout=120):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, text=True, timeout=timeout).stdout.strip()


def sql(statement, headers=False):
    # Use the existing credential inside the container. No password in argv or logs.
    shell = ('export SQLCMDPASSWORD="${MSSQL_SA_PASSWORD:-${SA_PASSWORD:-}}"; '
             'test -n "$SQLCMDPASSWORD" && exec /opt/mssql-tools18/bin/sqlcmd '
             '-S localhost -C -U sa -d retailops -b -l 20 -t 3600 -W -w 65535 -s "|" "$@"')
    args = [] if headers else ['-h', '-1']
    return output('/usr/bin/docker', 'exec', CONTAINER, 'sh', '-ec', shell, 'sh',
                  *args, '-Q', 'SET NOCOUNT ON; ' + statement, timeout=3660)


def rclone(*args, timeout=120):
    return output('/usr/bin/rclone', *args, timeout=timeout)


def preflight(folder_id, creating):
    mounts = json.loads(output('/usr/bin/docker', 'inspect', '--format', '{{json .Mounts}}', CONTAINER))
    roots = [m for m in mounts if m['Destination'] == '/var/opt/mssql' and m['RW']]
    require(len(roots) == 1, 'SQL Server data mount not found')
    directory = Path(roots[0]['Source']) / 'backup'
    require(directory.resolve(strict=True) == directory and directory.is_dir(), 'Unexpected backup directory')
    host = directory.stat()
    mounted = output('/usr/bin/docker', 'exec', CONTAINER, 'stat', '-c', '%d:%i', SQL_DIR)
    require(mounted == f'{host.st_dev}:{host.st_ino}', 'Server and container backup directories differ')
    folders = json.loads(rclone('lsjson', '--dirs-only', '--max-depth', '1', DRIVE))
    require([x['ID'] for x in folders if x['Name'] == FOLDER] == [folder_id], 'Drive folder missing, ambiguous or changed')
    size = int(sql("""
        IF DB_NAME() <> 'retailops' OR DATABASEPROPERTYEX(DB_NAME(),'Status') <> 'ONLINE'
           OR EXISTS (SELECT 1 FROM sys.database_files WHERE state_desc <> 'ONLINE')
           THROW 50100, 'Database or files not online', 1;
        SELECT COALESCE((SELECT TOP(1) CONVERT(bigint, compressed_backup_size) FROM msdb.dbo.backupset
          WHERE database_name=DB_NAME() AND type='D' AND is_damaged=0 AND backup_finish_date IS NOT NULL
          ORDER BY backup_finish_date DESC), (SELECT SUM(CONVERT(bigint,size))*8192 FROM sys.database_files WHERE type=0));"""))
    if creating:
        require(size > 0 and shutil.disk_usage(directory).free > size * 2 + 4 * GIB,
                'Insufficient local headroom for a new full backup')
        free = json.loads(rclone('about', '--json', DRIVE)).get('free')
        require(free is None or free > 2 * size, 'Insufficient Drive headroom')
    return directory


def create(name):
    sql(f"""IF EXISTS (SELECT 1 FROM sys.dm_exec_requests WHERE command LIKE 'BACKUP%' OR command LIKE 'RESTORE%')
                 THROW 50101, 'Another SQL backup or restore is active', 1;
             BACKUP DATABASE [retailops] TO DISK=N'{SQL_DIR}/{name}'
               WITH COMPRESSION, CHECKSUM, STOP_ON_ERROR, NAME=N'RetailOps weekly full database backup';""")


def verify_sql(name):
    device = f"DISK=N'{SQL_DIR}/{name}'"
    lines = sql(f'RESTORE HEADERONLY FROM {device};', headers=True).splitlines()
    require(len(lines) == 3, 'Expected exactly one SQL backup set')
    header = dict(zip(lines[0].split('|'), lines[2].split('|'), strict=True))
    expected = {'DatabaseName':'retailops', 'BackupType':'1', 'Position':'1', 'IsCopyOnly':'0',
                'IsDamaged':'0', 'HasBackupChecksums':'1'}
    require(all(header.get(k) == v for k,v in expected.items()), 'Unexpected SQL backup header')
    sql(f'RESTORE VERIFYONLY FROM {device} WITH FILE=1, CHECKSUM, STOP_ON_ERROR;')
    log('SQL full backup verified: ' + name)


def file_id(s):
    require(stat.S_ISREG(s.st_mode) and s.st_size > 0 and s.st_nlink == 1, 'Expected a single nonempty regular file')
    return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)


def upload_with_progress(path, folder_id, report):
    cmd = ['/usr/bin/rclone', 'copyto', str(path), DRIVE + path.name, '--drive-root-folder-id', folder_id,
           '--immutable', '--checksum', '--drive-chunk-size', '64M', '--use-json-log', '--stats', '10s', '--stats-log-level', 'NOTICE']
    with subprocess.Popen(cmd, stderr=subprocess.PIPE, text=True) as proc:
        def stats():
            for line in proc.stderr:
                try:
                    event = json.loads(line)
                    sent = event.get('stats', {}).get('bytes')
                    if isinstance(sent, int):
                        report(max(0, sent))
                    elif event.get('level') == 'error':
                        log('rclone: ' + str(event.get('msg', 'upload error'))[:300])
                except (ValueError, OSError):
                    continue
        reader = threading.Thread(target=stats, daemon=True)
        reader.start()
        try:
            require(proc.wait(timeout=7200) == 0, 'Drive transfer failed')
        finally:
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            reader.join()


def transfer(path, folder_id, *, verify_only=False, monitor=None):
    # Never search for a "latest" file. Hash, upload and remove only the same verified inode.
    original = file_id(path.lstat())
    if monitor: monitor.update(stage='sql_verify', bytes=original[2])
    verify_sql(path.name)
    if monitor: monitor.update(stage='hash')
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as local:
        require(file_id(os.fstat(local.fileno())) == original, 'Local backup changed before hashing')
        digest = hashlib.file_digest(local, 'sha256').hexdigest()
        if not verify_only:
            if monitor: monitor.update(stage='upload', uploadedBytes=0)
            upload_with_progress(path, folder_id, lambda n: monitor and monitor.update(uploadedBytes=min(n, original[2])))
        if monitor: monitor.update(stage='drive_verify', uploadedBytes=original[2])
        entries = json.loads(rclone('lsjson', '--drive-root-folder-id', folder_id, '--files-only',
                                    '--max-depth', '1', '--include', '/' + path.name, '--hash', DRIVE))
        matches = [x for x in entries if x['Name'] == path.name and not x['IsDir']]
        require(len(matches) == 1 and matches[0]['Size'] == original[2]
                and matches[0].get('Hashes', {}).get('sha256') == digest, 'Drive size or SHA-256 verification failed')
        require(file_id(path.lstat()) == original, 'Local backup changed; refusing cleanup')
        log(f'Drive verified: {FOLDER}/{path.name} bytes={original[2]} sha256={digest} id={matches[0]["ID"]}')
        if not verify_only:
            if monitor: monitor.update(stage='cleanup', driveVerifiedAt=now())
            require(file_id(path.lstat()) == original, 'Local backup changed; refusing cleanup')
            path.unlink()
            if monitor: monitor.update(stage='done', cleanedAt=now())
            log('Removed verified local file: ' + path.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--drive-folder-id', required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check', action='store_true', help='Read-only capacity and destination preflight')
    mode.add_argument('--verify-existing', metavar='NAME', help='Verify SQL and Drive, without writing or deleting')
    mode.add_argument('--resume', metavar='NAME', help='Retry an exact retained full backup after failure')
    mode.add_argument('--scheduled', action='store_true', help='Weekly cron invocation')
    mode.add_argument('--monitor-refresh', action='store_true', help='Refresh host schedule and Drive inventory; no backup')
    args = parser.parse_args()
    require(re.fullmatch(r'[A-Za-z0-9_-]+', args.drive_folder_id), 'Invalid folder ID')
    os.umask(0o077)
    if args.monitor_refresh:
        refresh_monitor(args.drive_folder_id)
        return
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    name = args.verify_existing or args.resume or f'retailops_full_{stamp}_{uuid4().hex[:12]}.bak'
    require(NAME.fullmatch(name), 'Expected an exact standard full backup filename')
    if not (args.check or args.verify_existing):
        trigger = 'resume' if args.resume else 'scheduled' if args.scheduled else 'manual'
        with RunMonitor(trigger, name) as monitor:
            run_locked(args, name, monitor)
        try:
            refresh_monitor(args.drive_folder_id)
        except Exception as exc:
            log(f'Backup succeeded; inventory refresh failed ({type(exc).__name__})')
        return
    run_locked(args, name, None)


def run_locked(args, name, monitor):
    with open('/run/retailops-weekly-backup.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        existing = args.verify_existing or args.resume
        if monitor: monitor.update(stage='preflight')
        directory = preflight(args.drive_folder_id, not existing)
        if args.check:
            log('Preflight passed for retailops and ' + DRIVE + FOLDER)
            return
        path = directory / name
        if not existing:
            require(not os.path.lexists(path), 'Backup path already exists')
            if monitor: monitor.update(stage='backup')
            log('Starting standard full backup: ' + str(path))
            create(name)
        transfer(path, args.drive_folder_id, verify_only=bool(args.verify_existing), monitor=monitor)


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        operation = 'Backup inventory probe' if '--monitor-refresh' in sys.argv else 'Weekly backup'
        message = f'{operation} FAILED: {exc}'
        log(message)
        syslog.openlog('retailops-weekly-backup')
        syslog.syslog(syslog.LOG_ERR, message)
        sys.exit(1)
