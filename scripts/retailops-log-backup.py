#!/usr/bin/python3
import argparse
from datetime import datetime, timedelta, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import syslog
from uuid import uuid4

CONTAINER = 'retailops-sqlserver'
SQL_DIR = '/var/opt/mssql/backup'
NAME = re.compile(r'retailops_log_\d{8}T\d{6}Z(?:_[0-9a-f]{12})?\.trn|retailops_log_after_kill\.trn')
FULL_NAME = re.compile(r'retailops_full_\d{8}T\d{6}Z(?:_[0-9a-f]{12})?\.bak')
RETENTION_HOURS = 48
DRIVE = 'Developer:'
FOLDER = 'RetailOps-Backups'
FOLDER_ID = '1hr-PPLN-oovyKkxtPzf61Liloe3VOGC6'
REMOTE_RETENTION_DAYS = 8


def now():
    return datetime.now(timezone.utc)


def log(message):
    print(now().isoformat(timespec='seconds'), message, flush=True)


def output(*args, timeout=600):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, text=True, timeout=timeout).stdout.strip()


def sql(statement, headers=False, database='retailops'):
    shell = ('export SQLCMDPASSWORD="${MSSQL_SA_PASSWORD:-${SA_PASSWORD:-}}"; '
             'test -n "$SQLCMDPASSWORD" && exec /opt/mssql-tools18/bin/sqlcmd '
             '-S localhost -C -U sa -d ' + database + ' -b -l 20 -t 3600 -W -w 65535 -s "|" "$@"')
    args = [] if headers else ['-h', '-1']
    return output('/usr/bin/docker', 'exec', CONTAINER, 'sh', '-ec', shell, 'sh',
                  *args, '-Q', 'SET NOCOUNT ON; ' + statement, timeout=3660)


def backup_dir():
    mounts = json.loads(output('/usr/bin/docker', 'inspect', '--format', '{{json .Mounts}}', CONTAINER))
    roots = [m for m in mounts if m['Destination'] == '/var/opt/mssql' and m['RW']]
    if len(roots) != 1:
        raise RuntimeError('SQL Server data mount not found')
    directory = Path(roots[0]['Source']) / 'backup'
    if directory.resolve(strict=True) != directory or not directory.is_dir():
        raise RuntimeError('Unexpected backup directory')
    mounted = output('/usr/bin/docker', 'exec', CONTAINER, 'stat', '-c', '%d:%i', SQL_DIR)
    host = directory.stat()
    if mounted != f'{host.st_dev}:{host.st_ino}':
        raise RuntimeError('Server and container backup directories differ')
    return directory


def verify(name):
    device = f"DISK=N'{SQL_DIR}/{name}'"
    lines = sql('RESTORE HEADERONLY FROM ' + device + ';', headers=True).splitlines()
    if len(lines) != 3:
        raise RuntimeError('Expected exactly one SQL backup set')
    header = dict(zip(lines[0].split('|'), lines[2].split('|'), strict=True))
    expected = {'DatabaseName': 'retailops', 'BackupType': '2', 'IsCopyOnly': '0',
                'IsDamaged': '0', 'HasBackupChecksums': '1'}
    if not all(header.get(k) == v for k, v in expected.items()):
        raise RuntimeError('Unexpected SQL log backup header')
    sql(f'RESTORE VERIFYONLY FROM {device} WITH FILE=1, CHECKSUM, STOP_ON_ERROR;')


def prune(directory, hours):
    cutoff = (now() - timedelta(hours=hours)).timestamp()
    removed = 0
    for path in sorted(directory.iterdir()):
        if not NAME.fullmatch(path.name) or not path.is_file():
            continue
        st = path.lstat()
        if st.st_mtime < cutoff and st.st_nlink == 1:
            path.unlink()
            removed += 1
    return removed


def rclone(*args, timeout=600):
    return output('/usr/bin/rclone', *args, timeout=timeout)


def file_id(path):
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_size <= 0 or st.st_nlink != 1:
        raise RuntimeError('Expected a single nonempty regular log backup')
    return (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns)


def sha256(path):
    with open(path, 'rb', buffering=1024 * 1024) as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def drive_remote(name='', hash_name=False):
    args = ['lsjson', '--files-only', '--max-depth', '1', '--drive-root-folder-id', FOLDER_ID]
    if name:
        args += ['--include', '/' + name]
    if hash_name:
        args += ['--hash']
    return [x for x in json.loads(rclone(*args, DRIVE))
            if not x['IsDir'] and NAME.fullmatch(x['Name'])]


def check_drive_folder():
    folders = json.loads(rclone('lsjson', '--dirs-only', '--max-depth', '1', DRIVE))
    if [x['ID'] for x in folders if x['Name'] == FOLDER] != [FOLDER_ID]:
        raise RuntimeError('Drive folder missing, ambiguous or changed')


def upload_remote(path):
    check_drive_folder()
    original = file_id(path)
    digest = sha256(path)
    if file_id(path) != original:
        raise RuntimeError('Local log backup changed before upload')
    matches = [x for x in drive_remote(path.name, hash_name=True) if x['Name'] == path.name]
    if len(matches) == 1 and matches[0]['Size'] == original[2] and matches[0].get('Hashes', {}).get('sha256') == digest:
        log(f'Drive already verified: {FOLDER}/{path.name}')
        return
    if matches:
        raise RuntimeError('Conflicting file already exists on Drive: ' + path.name)
    rclone('copyto', str(path), DRIVE + path.name, '--drive-root-folder-id', FOLDER_ID,
           '--immutable', '--checksum', '--drive-chunk-size', '64M', timeout=3600)
    matches = [x for x in drive_remote(path.name, hash_name=True) if x['Name'] == path.name]
    if not (len(matches) == 1 and matches[0]['Size'] == original[2]
            and matches[0].get('Hashes', {}).get('sha256') == digest):
        raise RuntimeError('Drive size or SHA-256 verification failed: ' + path.name)
    if file_id(path) != original:
        raise RuntimeError('Local log backup changed; refusing to report success')
    log(f'Drive verified: {FOLDER}/{path.name} bytes={original[2]} sha256={digest}')


def prune_remote():
    entries = drive_remote()
    if len(entries) <= 2:
        return 0
    cutoff = (now() - timedelta(days=REMOTE_RETENTION_DAYS)).timestamp()
    removed = 0
    for entry in entries:
        modified = datetime.fromisoformat(entry['ModTime'].replace('Z', '+00:00')).timestamp()
        if modified < cutoff:
            rclone('deletefile', DRIVE + entry['Name'], '--drive-root-folder-id', FOLDER_ID)
            removed += 1
    return removed


def sync_remote(directory):
    uploaded = 0
    for path in sorted(directory.iterdir()):
        if NAME.fullmatch(path.name) and path.is_file():
            before = len(drive_remote(path.name))
            if before == 0:
                upload_remote(path)
                uploaded += 1
    log(f'Remote synced {uploaded} log backups; pruned {prune_remote()} expired remote log backups')


def verify_chain(directory):
    lines = sql("""
        SELECT bs.type, bs.first_lsn, bs.last_lsn, bs.checkpoint_lsn, bs.database_backup_lsn,
               bs.backup_finish_date, mf.physical_device_name
        FROM msdb.dbo.backupset bs
        JOIN msdb.dbo.backupmediafamily mf ON mf.media_set_id = bs.media_set_id
        WHERE bs.database_name = 'retailops' AND bs.type IN ('D','L') AND bs.is_damaged = 0
          AND bs.backup_finish_date >= '2026-12-28T05:00:00'
        ORDER BY bs.backup_finish_date;
    """, 'msdb').splitlines()
    records = []
    for line in lines:
        kind, first_lsn, last_lsn, checkpoint_lsn, db_backup_lsn, finish, device = line.split('|')
        name = os.path.basename(device.strip())
        if not (NAME.fullmatch(name) or FULL_NAME.fullmatch(name)) or not (directory / name).is_file():
            continue
        records.append(dict(kind=kind, first=int(first_lsn), last=int(last_lsn),
                            checkpoint=int(checkpoint_lsn), base=int(db_backup_lsn),
                            finish=finish.strip(), name=name))
    records.sort(key=lambda r: (0 if r['kind'] == 'D' else 1, r['first']))
    if not records or records[0]['kind'] != 'D':
        raise RuntimeError('No local full backup found for chain verification')
    for record in records:
        device = f"DISK=N'{SQL_DIR}/{record['name']}'"
        sql(f'RESTORE VERIFYONLY FROM {device} WITH FILE=1, CHECKSUM, STOP_ON_ERROR;')
    base = records[0]['checkpoint']
    prev_lsn = base
    logs = 0
    for record in records[1:]:
        if record['kind'] != 'L':
            raise RuntimeError('Unexpected full backup in log chain')
        if record['base'] != base:
            raise RuntimeError('Log backup belongs to a different recovery base: ' + record['name'])
        if record['first'] > prev_lsn or record['last'] < prev_lsn:
            raise RuntimeError('Log chain gap at ' + record['name'])
        prev_lsn = record['last']
        logs += 1
    total_gib = sum((directory / r['name']).stat().st_size for r in records) / (1024 ** 3)
    log(f'Chain OK: 1 full + {logs} log backups, {total_gib:.2f} GiB, from {records[0]["finish"]} to {records[-1]["finish"]}')


def main():
    parser = argparse.ArgumentParser(description='Verified local and offsite transaction log backup with retention')
    parser.add_argument('--prune-only', action='store_true')
    parser.add_argument('--verify-chain', action='store_true')
    parser.add_argument('--sync-remote', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    with open('/run/retailops-log-backup.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        directory = backup_dir()
        if args.verify_chain:
            verify_chain(directory)
            return
        if args.prune_only:
            log(f'Pruned {prune(directory, RETENTION_HOURS)} expired local log backups')
            log(f'Pruned {prune_remote()} expired remote log backups')
            return
        if args.sync_remote:
            sync_remote(directory)
            return
        active = sql("SELECT COUNT(*) FROM sys.dm_exec_requests WHERE command LIKE 'BACKUP%' OR command LIKE 'RESTORE%'")
        if active != '0':
            raise RuntimeError('Another SQL backup or restore is active')
        name = f"retailops_log_{now().strftime('%Y%m%dT%H%M%SZ')}_{uuid4().hex[:12]}.trn"
        path = directory / name
        if os.path.lexists(path):
            raise RuntimeError('Backup path already exists')
        log('Starting transaction log backup: ' + name)
        sql(f"BACKUP LOG [retailops] TO DISK=N'{SQL_DIR}/{name}' "
            "WITH COMPRESSION, CHECKSUM, STOP_ON_ERROR, NAME=N'RetailOps transaction log backup'")
        verify(name)
        log(f'Verified transaction log backup: {name} bytes={path.stat().st_size}')
        upload_remote(path)
        log(f'Pruned {prune(directory, RETENTION_HOURS)} expired local log backups')
        log(f'Pruned {prune_remote()} expired remote log backups')


if __name__ == '__main__':
    try:
        main()
    except (Exception, BlockingIOError) as exc:
        message = 'Log backup FAILED: ' + str(exc)
        log(message)
        syslog.openlog('retailops-log-backup')
        syslog.syslog(syslog.LOG_ERR, message)
        sys.exit(1)
