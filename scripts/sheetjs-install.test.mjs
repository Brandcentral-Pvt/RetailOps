import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('frontend and backend install the same locked SheetJS archive without a remote tarball', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const archives = ['', 'backend'].map(project => {
    const dir = resolve(root, project);
    const manifest = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(resolve(dir, 'package-lock.json'), 'utf8'));
    const spec = manifest.dependencies.xlsx;
    const entry = lock.packages['node_modules/xlsx'];
    assert.match(spec, /^file:/);
    assert.equal(lock.packages[''].dependencies.xlsx, spec);
    assert.equal(entry.resolved, spec);
    const archive = resolve(dir, spec.slice('file:'.length));
    const digest = createHash('sha512').update(readFileSync(archive)).digest('base64');
    assert.equal(entry.integrity, 'sha512-' + digest);
    return archive;
  });
  assert.equal(archives[0], archives[1]);
});
