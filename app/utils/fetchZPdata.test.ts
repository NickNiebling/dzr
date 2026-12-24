import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchRiderdata } from './fetchZPdata.ts';

test('missing riders are quiet but upstream failures remain visible', async (t) => {
  const key = process.env.ZR_AUTH_KEY;
  t.after(() => {
    if (key === undefined) delete process.env.ZR_AUTH_KEY;
    else process.env.ZR_AUTH_KEY = key;
  });
  process.env.ZR_AUTH_KEY = 'test';
  const log = t.mock.method(console, 'error', () => {});
  let status = 404;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  assert.equal(await fetchRiderdata('42'), 'not-found');
  assert.equal(log.mock.callCount(), 0);
  status = 503;
  assert.equal(await fetchRiderdata('42'), null);
  assert.equal(log.mock.callCount(), 1);
});
