# RetailOps weekly database backup

The production host uses **root's crontab at 02:00 UTC Sunday (07:30 IST)**. One process performs the full SQL Server `retailops` backup, upload and verification in sequence. No PM2 scheduler or second upload timer is needed.

Install `scripts/retailops-weekly-backup.py` as `/usr/local/sbin/retailops-weekly-backup` owned by root, mode `0750`. Use the verified folder ID of `Developer:RetailOps-Backups` from root's existing rclone configuration. The ID pins the upload to the same Drive folder even if a similarly named directory exists. The host needs Python 3.11+, Docker, the container's `sqlcmd`, rclone with Drive SHA-256 support, and the existing SQL and Drive credentials. No credentials belong in the cron line.

```cron
0 2 * * 0 /usr/local/sbin/retailops-weekly-backup --drive-folder-id FOLDER_ID --scheduled >> /var/log/retailops-backup.log 2>&1
15 * * * * /usr/local/sbin/retailops-weekly-backup --drive-folder-id FOLDER_ID --monitor-refresh >> /var/log/retailops-backup.log 2>&1
```

Replace `FOLDER_ID` with the actual ID. When installing, remove **only** the superseded `backup-db.js` and `upload-backup.js` cron entries. The schedule assumes the host timezone is UTC. Reinstall the root-owned executable after any runner update.

Each run writes a new `retailops_full_<UTC timestamp>_<unique suffix>.bak` directly to the SQL volume. It checks the SQL backup header and runs `RESTORE VERIFYONLY WITH CHECKSUM`. It uploads that file without overwriting a different remote file, then checks that exactly one remote object has that filename, byte size and SHA-256. Only then does it remove that specific local file. Nothing on Drive is pruned. This is backup verification, not a test restore.

`/var/log/retailops-backup.log` records the filename, Drive file ID, checksum and cleanup result. Failures exit nonzero and are also logged to syslog under `retailops-weekly-backup`; a failed or partial local file is retained. To retry a retained backup, run the installed command with the same folder ID and `--resume EXACT_FILENAME`; it repeats SQL verification before uploading. Use `--check` for a preflight or `--verify-existing EXACT_FILENAME` for SQL and offsite verification with no upload or deletion. Concurrent invocations are blocked by a host lock.

## Monitoring

Open **Settings → Database backups** (`/settings/backups`, `settings_manage` required). The API reads snapshots in `/var/lib/retailops-backup-monitor/`; it never executes privileged backup commands. The runner owns this directory. If the API runs under a separate service account, grant its group read/traverse only (directory `0750`, snapshots `0640` with an inherited group), and mount it read-only for container deployments.

Run `--monitor-refresh` once at installation. It inventories `.bak` files in the pinned Drive folder, checks cron and the configured weekly entry, and records when monitoring began. It runs hourly and after successful backup jobs. The screen distinguishes stored Drive files (including pre-monitoring backups) from backup attempts since tracking began. `--check`, `--verify-existing` and inventory probes are not backup attempts. Each new run and resume records progress, a 15-second heartbeat, and terminal status. A missing heartbeat for two minutes is marked stalled rather than successful or failed. An absent scheduled start after a 15-minute grace period or an inventory probe older than two hours is flagged. The dashboard polls every ten seconds; the full JSON history remains on the host. SQL, provider errors and credentials are never returned by the monitor endpoint.
