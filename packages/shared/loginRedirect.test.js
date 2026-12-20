const test = require('node:test');
const assert = require('node:assert/strict');
const { unstable_getResponseFromNextConfig, getRedirectUrl } = require('next/experimental/testing/server');

test('every apex path moves to the www OAuth host with the original query', async (t) => {
  const { default: nextConfig } = await import('../../next.config.mjs');
  const previous = process.env.NEXTAUTH_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = previous;
  });
  const apex = 'dzrracingseries.com';
  const visit = (host, path) => unstable_getResponseFromNextConfig({
    url: 'https://' + host + path, headers: { host }, nextConfig,
  });
  process.env.NEXTAUTH_URL = 'http://localhost:3000';
  assert.equal(getRedirectUrl(await visit(apex, '/login')), null);

  process.env.NEXTAUTH_URL = 'https://www.dzrracingseries.com/';
  for (const path of ['/', '/login', '/join/payment', '/join/zwift-id', '/join/complete', '/members-zone/profile']) {
    const target = path + '?callbackUrl=%2Fmembers-zone%3Ftab%3Dteam&ref=discord';
    const response = await visit(apex, target);
    assert.equal(response.status, 307);
    assert.equal(getRedirectUrl(response), 'https://www.' + apex + target);
    assert.equal(getRedirectUrl(await visit('www.' + apex, target)), null);
  }
  assert.equal(getRedirectUrl(await visit('dzrracingseriesXcom', '/login')), null);
});
