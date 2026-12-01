import test from 'node:test';
import assert from 'node:assert/strict';
import { otherSession } from '../../core/second_start.mjs';

const here = { socket: '/h/.config/herdr/herdr.sock', session: 'default' };

test('SS01 a second start for the same session, or with no session named, asks for nothing else', () => {
  for (const argv of [[], ['/app'], ['/app', '--socket', here.socket], [`--socket=${here.socket}`, '/app'], ['/app', '--session', 'default'], ['--socket=/h/.config/herdr/../herdr/herdr.sock']]) assert.equal(otherSession(argv, here), null, JSON.stringify(argv));
  for (const argv of [null, undefined, 'x', 7, [1, null, {}]]) assert.equal(otherSession(argv, here), null);
});

test('SS02 a second start for another socket or session names both, in either way of writing the option and wherever Chromium moved it', () => {
  const want = { asked: '/tmp/x/herdr.sock', current: here.socket };
  assert.deepEqual(otherSession(['/app', '--socket', '/tmp/x/herdr.sock'], here), want);
  assert.deepEqual(otherSession(['--socket=/tmp/x/herdr.sock', '--user-data-dir=/u', '/app'], here), want);
  assert.deepEqual(otherSession(['/app', '--session=work'], here), { asked: 'work', current: 'default' });
  assert.deepEqual(otherSession(['/app', '--session', 'work'], here), { asked: 'work', current: 'default' });
});

test('SS03 an option split from its value is not read as a value, and an unknown current session gives no false alarm', () => {
  assert.equal(otherSession(['--socket', '--user-data-dir=/u', '/app', '/tmp/x/herdr.sock'], here), null);
  assert.equal(otherSession(['--socket=/tmp/x/herdr.sock'], {}), null);
  assert.equal(otherSession(['--session', 'work'], { socket: here.socket }), null);
});
