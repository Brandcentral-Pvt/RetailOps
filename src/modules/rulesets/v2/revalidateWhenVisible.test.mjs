import test from 'node:test';
import assert from 'node:assert/strict';
import { revalidateWhenVisible } from './revalidateWhenVisible.mjs';

test('return to a visible workspace rechecks once for either browser event order', () => {
  const page = new EventTarget(), target = new EventTarget();
  const visibility = state => {
    page.visibilityState = state;
    page.dispatchEvent(new Event('visibilitychange'));
  };
  const focus = () => target.dispatchEvent(new Event('focus'));
  const blur = () => target.dispatchEvent(new Event('blur'));
  page.visibilityState = 'visible';
  let calls = 0;
  const stop = revalidateWhenVisible(() => calls++, page, target);
  assert.equal(calls, 0);
  blur();
  visibility('hidden');
  focus();
  assert.equal(calls, 0);
  visibility('visible');
  focus();
  assert.equal(calls, 1);
  blur();
  focus();
  visibility('visible');
  assert.equal(calls, 2);
  visibility('hidden');
  visibility('visible');
  assert.equal(calls, 3);
  stop();
  blur();
  focus();
  visibility('hidden');
  visibility('visible');
  assert.equal(calls, 3);
});
