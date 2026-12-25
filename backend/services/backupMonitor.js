'use strict';

// Read only atomic, sanitized snapshots from the host. Never invoke Docker, SQL,
// crontab or rclone on behalf of an HTTP request.
const fs = require('node:fs/promises');
const path = require('node:path');
const DIRECTORY = '/var/lib/retailops-backup-monitor';
const HOUR = 3600000, WEEK = 7 * 24 * HOUR;
const stages = ['lock','preflight','backup','sql_verify','hash','upload','drive_verify','cleanup','done'];
const failures = ['already_running','timeout','stage_failed','drive_mismatch','drive_folder_changed','disk_space','drive_space','transfer_failed','sql_header','file_changed'];
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const filename = value => typeof value === 'string' && /^retailops_[a-z0-9_.-]{1,110}\.bak$/i.test(value) ? value : null;
const load = async (directory, file) => JSON.parse(await fs.readFile(path.join(directory, file), 'utf8'));

async function readBackupMonitor(directory = DIRECTORY, at = Date.now()) {
  const host = await load(directory, 'host.json');
  if (!time(host.checkedAt) || !time(host.trackingSince)) throw Error('Invalid backup probe');
  const names = (await fs.readdir(directory)).filter(s => /^run-[0-9a-f]{32}\.json$/.test(s));
  const runs = [];
  let corrupt = 0;
  for (let i=0; i<names.length; i+=16) {
    const entries = await Promise.all(names.slice(i,i+16).map(async n => {
      try { return [n, await load(directory, n)]; } catch { return [n, null]; }
    }));
    for (const [name,data] of entries) {
      if (!data || !time(data.startedAt) || !time(data.updatedAt) || !filename(data.file) || !stages.includes(data.stage) ||
          !['manual','scheduled','resume'].includes(data.trigger) || !['running','failed','succeeded'].includes(data.status)) {
        corrupt++;
        continue;
      }
      const stale = data.status === 'running' && at-Date.parse(data.updatedAt)>120000;
      runs.push({id:name.slice(4,-5), file:data.file, trigger:data.trigger, stage:data.stage, status:stale?'stalled':data.status,
        startedAt:time(data.startedAt), updatedAt:time(data.updatedAt), endedAt:time(data.endedAt), bytes:number(data.bytes),
        uploadedBytes:number(data.uploadedBytes), driveVerifiedAt:time(data.driveVerifiedAt), cleanedAt:time(data.cleanedAt),
        failure:failures.includes(data.failure)?data.failure:null});
    }
  }
  runs.sort((a,b)=>b.startedAt.localeCompare(a.startedAt));
  const lastSlot = new Date(at); lastSlot.setUTCDate(lastSlot.getUTCDate()-lastSlot.getUTCDay());lastSlot.setUTCHours(2,0,0,0);
  const due = +lastSlot > at ? +lastSlot-WEEK : +lastSlot;
  const missed = Date.parse(host.trackingSince)<=due && at-due>15*60000 && !runs.some(r=>r.trigger==='scheduled' && Date.parse(r.startedAt)>=due);
  const driveFiles = (host.driveFiles || []).filter(f=>filename(f.name)).map((f,key)=>({key,name:f.name,bytes:number(f.bytes),modifiedAt:time(f.modifiedAt)}));
  return { asOf:new Date(at).toISOString(), trackingSince:time(host.trackingSince),
    schedule:{ cronActive:host.cronActive===true, installed:host.scheduleInstalled===true, checkedAt:time(host.checkedAt),
      probeStale:at-Date.parse(host.checkedAt)>2*HOUR, missed, nextAt:new Date(due+WEEK).toISOString() },
    drive:{checkedAt:time(host.driveCheckedAt), available:host.probeOk===true, count:number(host.driveCount), files:driveFiles},
    counts:{ attempts:runs.length, succeeded:runs.filter(r=>r.status==='succeeded').length, failed:runs.filter(r=>r.status==='failed').length,
      stalled:runs.filter(r=>r.status==='stalled').length, running:runs.filter(r=>r.status==='running').length, ...(corrupt > 0 ? { corrupt } : {}) },
    active:runs.find(r=>r.status==='running')||null, lastFailure:runs.find(r=>r.status==='failed')||null, history:runs.slice(0,50) };
}
module.exports = { readBackupMonitor };
