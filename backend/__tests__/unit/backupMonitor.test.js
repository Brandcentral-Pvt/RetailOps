const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readBackupMonitor } = require('../../services/backupMonitor');

test('Drive inventory is independent from run outcomes, missed starts, and heartbeats', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-monitor-'));
  const at = Date.parse('2026-12-13T02:20:00Z'); // Sunday, after the grace period
  const put = (file, body) => fs.writeFile(path.join(dir,file),JSON.stringify(body));
  const rec = { file:'retailops_full_20261213T020000Z.bak',trigger:'scheduled', stage:'upload',status:'running',
    startedAt:'2026-12-13T02:00:00Z',updatedAt:'2026-12-13T02:19:58Z',bytes:500,uploadedBytes:100 };
  try {
    await put('host.json',{trackingSince:'2026-12-10T00:00:00Z',checkedAt:'2026-12-13T02:15:00Z',driveCheckedAt:'2026-12-13T02:15:00Z',
      cronActive:true,scheduleInstalled:true,probeOk:true,driveCount:5,driveFiles:[]});
    let result=await readBackupMonitor(dir,at);
    expect(result.schedule.missed).toBe(true); expect(result.counts.attempts).toBe(0);expect(result.drive.count).toBe(5);
    await put('run-'+ '1'.repeat(32)+'.json',rec);
    await put('run-'+ '2'.repeat(32)+'.json',{...rec,trigger:'manual',status:'failed',stage:'drive_verify',failure:'drive_mismatch',rawError:'private'});
    result=await readBackupMonitor(dir,at);
    expect(result.schedule).toMatchObject({missed:false,probeStale:false,nextAt:'2026-12-20T02:00:00.000Z'});
    expect(result.active.uploadedBytes).toBe(100);expect(result.counts).toEqual({attempts:2,failed:1,running:1,stalled:0,succeeded:0});
    expect(result.lastFailure.failure).toBe('drive_mismatch'); expect(result.lastFailure.rawError).toBeUndefined();
    result=await readBackupMonitor(dir,at+3*3600000);
    expect(result.active).toBeNull();expect(result.counts.stalled).toBe(1);expect(result.schedule.probeStale).toBe(true);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});
