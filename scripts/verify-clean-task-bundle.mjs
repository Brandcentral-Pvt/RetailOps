import {assertTaskUiGraph} from './task-ui-boundary.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const manifest=JSON.parse(fs.readFileSync('dist/.vite/manifest.json','utf8'));
const sources=Object.keys(manifest);
const retired=['MyDayPage.jsx','OperationsCenterPage.jsx','ReviewQueuePage.jsx','TaskTemplatesPage.jsx','TaskReportsPage.jsx','TemplateDetailPage.jsx'];
for(const name of retired)assert.ok(!sources.includes('src/modules/tasks/pages/'+name),'Retained operational page still emitted: '+name);
for(const name of ['CleanTasksWorkspace.jsx','CanonicalTemplateIdentityPage.jsx','LegacyArchivePage.jsx','RecurringTasksPage.jsx'])assert.ok(sources.includes('src/modules/tasks/pages/'+name),'Required clean page not emitted: '+name);
console.log('Clean Tasks build excludes six historical operational entry chunks; canonical and archive entries remain.');

const inventory=JSON.parse(fs.readFileSync('dist/task-ui-inventory.json','utf8'));
assert.equal(inventory.schemaVersion,1);
assert.deepEqual(assertTaskUiGraph(inventory.modules.map(p=>'src/modules/tasks/'+p)),inventory.modules);
console.log('Verified full task UI module inventory.');
