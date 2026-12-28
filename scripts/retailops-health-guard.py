#!/usr/bin/python3
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
import sys
import syslog
import tempfile

CONTAINER = 'retailops-sqlserver'
MONITOR = Path('/var/lib/retailops-health-monitor')
DISK_WARN_PCT = 15
DISK_WARN_GIB = 20
LOG_WARN_PCT = 80
LOG_WARN_MINUTES = 45
FULL_WARN_DAYS = 8
IDLE_TX_WARN_MINUTES = 15


def now():
    return datetime.now(timezone.utc)


def log(message):
    print(now().isoformat(timespec='seconds'), message, flush=True)


def output(*args, timeout=120):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, text=True, timeout=timeout).stdout.strip()


def sql(statement, database='retailops'):
    shell = ('export SQLCMDPASSWORD="${MSSQL_SA_PASSWORD:-${SA_PASSWORD:-}}"; '
             'test -n "$SQLCMDPASSWORD" && exec /opt/mssql-tools18/bin/sqlcmd '
             '-S localhost -C -U sa -d ' + database + ' -b -l 20 -W -w 65535 -s "|" "$@"')
    return output('/usr/bin/docker', 'exec', CONTAINER, 'sh', '-ec', shell, 'sh', '-h', '-1',
                  '-Q', 'SET NOCOUNT ON; ' + statement, timeout=120)


def snapshot(path, data):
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


def sql_int(statement, database='retailops'):
    return int(sql(statement, database).splitlines()[0])


def collect():
    usage = os.statvfs('/')
    free_gib = usage.f_bavail * usage.f_frsize / (1024 ** 3)
    total_gib = usage.f_blocks * usage.f_frsize / (1024 ** 3)
    free_pct = 100 * usage.f_bavail / usage.f_blocks
    rows = sql("""
        SELECT DB_NAME(), DATABASEPROPERTYEX(DB_NAME(),'Recovery'), log_reuse_wait_desc FROM sys.databases WHERE name=DB_NAME();
        SELECT total_log_size_in_bytes/1048576, used_log_space_in_bytes/1048576 FROM sys.dm_db_log_space_usage;
        SELECT name, CAST(size/128.0 AS int), CAST(FILEPROPERTY(name,'SpaceUsed')/128.0 AS int) FROM sys.database_files;
    """).splitlines()
    dbname, recovery, reuse_wait = rows[0].split('|')
    log_total_mb, log_used_mb = rows[1].split('|')
    files = [dict(name=p[0], size_mb=int(p[1]), used_mb=int(p[2])) for p in (r.split('|') for r in rows[2:])]
    msdb_rows = sql("""
        SELECT TOP(1) type, backup_finish_date FROM msdb.dbo.backupset
          WHERE database_name='retailops' AND type='D' AND is_damaged=0 AND backup_finish_date IS NOT NULL
          ORDER BY backup_finish_date DESC;
        SELECT TOP(1) type, backup_finish_date FROM msdb.dbo.backupset
          WHERE database_name='retailops' AND type='L' AND is_damaged=0 AND backup_finish_date IS NOT NULL
          ORDER BY backup_finish_date DESC;
    """, 'msdb').splitlines()
    last_full = msdb_rows[0].split('|')[1].strip() if msdb_rows[0].split('|')[1].strip() else None
    last_log = msdb_rows[1].split('|')[1].strip() if msdb_rows[1].split('|')[1].strip() else None
    idle = sql("""
        SELECT s.session_id, DATEDIFF(MINUTE, t.transaction_begin_time, GETUTCDATE()),
               (SELECT TOP(1) resource_description FROM sys.dm_tran_locks l
                 WHERE l.request_session_id=s.session_id AND l.resource_type='APPLICATION')
        FROM sys.dm_tran_active_transactions t
        JOIN sys.dm_tran_session_transactions st ON st.transaction_id=t.transaction_id
        JOIN sys.dm_exec_sessions s ON s.session_id=st.session_id
        WHERE t.transaction_type=1 AND s.status='sleeping'
          AND DATEDIFF(MINUTE, t.transaction_begin_time, GETUTCDATE()) >= 15
        ORDER BY t.transaction_begin_time;
    """).splitlines()
    idle_tx = [dict(session_id=int(p[0]), minutes=int(p[1]), applock=p[2].strip())
               for p in (r.split('|') for r in idle) if len(p) >= 2]
    return dict(checkedAt=now().isoformat(timespec='seconds'),
                disk=dict(freeGib=round(free_gib, 1), totalGib=round(total_gib, 1), freePct=round(free_pct, 1)),
                database=dict(name=dbname, recovery=recovery, logReuseWait=reuse_wait,
                              logTotalMb=int(log_total_mb), logUsedMb=int(log_used_mb), files=files),
                backups=dict(lastFull=last_full, lastLog=last_log), idleTransactions=idle_tx)


def parse_utc(value):
    text = value.strip().replace('Z', '+00:00')
    parsed = datetime.fromisoformat(text)
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def alerts_for(state):
    alerts = []
    disk = state['disk']
    if disk['freePct'] < DISK_WARN_PCT or disk['freeGib'] < DISK_WARN_GIB:
        alerts.append(f"disk low: {disk['freeGib']} GiB free ({disk['freePct']}%)")
    db = state['database']
    log_pct = 100 * db['logUsedMb'] / max(1, db['logTotalMb'])
    if log_pct > LOG_WARN_PCT:
        alerts.append(f"log used {log_pct:.1f}% ({db['logUsedMb']}/{db['logTotalMb']} MB), reuse_wait={db['logReuseWait']}")
    if db['logReuseWait'] not in ('NOTHING', 'LOG_BACKUP'):
        alerts.append(f"log reuse wait={db['logReuseWait']}")
    last_log = state['backups']['lastLog']
    if last_log:
        age_min = (now() - parse_utc(last_log)).total_seconds() / 60
        if age_min > LOG_WARN_MINUTES:
            alerts.append(f"log backup stale: {age_min:.0f} min")
    else:
        alerts.append('no transaction log backup found')
    last_full = state['backups']['lastFull']
    if last_full:
        age_days = (now() - parse_utc(last_full)).total_seconds() / 86400
        if age_days > FULL_WARN_DAYS:
            alerts.append(f"full backup stale: {age_days:.1f} days")
    else:
        alerts.append('no full backup found')
    for tx in state['idleTransactions']:
        alerts.append(f"idle transaction {tx['minutes']}m session={tx['session_id']} applock={tx['applock']}")
    return alerts


def main():
    os.umask(0o077)
    state_path = MONITOR / 'health.json'
    prev = json.loads(state_path.read_text()) if state_path.exists() else {}
    state = collect()
    alerts = alerts_for(state)
    state['alerts'] = alerts
    state['healthy'] = not alerts
    snapshot(state_path, state)
    prev_alerts = set(prev.get('alerts', []))
    for alert in alerts:
        if alert not in prev_alerts:
            message = 'RetailOps health alert: ' + alert
            log(message)
            syslog.openlog('retailops-health')
            syslog.syslog(syslog.LOG_WARNING, message)
    if alerts and prev_alerts == set(alerts):
        pass
    elif not alerts and prev_alerts:
        log('RetailOps health alerts cleared')
        syslog.openlog('retailops-health')
        syslog.syslog(syslog.LOG_INFO, 'RetailOps health alerts cleared')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        message = 'RetailOps health check FAILED: ' + str(exc)
        log(message)
        syslog.openlog('retailops-health')
        syslog.syslog(syslog.LOG_ERR, message)
        sys.exit(1)
