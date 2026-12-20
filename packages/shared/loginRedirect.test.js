const test = require('node:test');
const assert = require('node:assert/strict');

test('only the production apex login moves to the configured www callback host', async (t) => {
  const { default: config } = await import('../../next.config.mjs');
  const previous = process.env.NEXTAUTH_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXTAUTH_URL;
    else process.env.NEXTAUTH_URL = previous;
  });
  process.env.NEXTAUTH_URL = 'http://localhost:3000';
  const local = await config.redirects();
  assert.ok(!local.some(rule => rule.source === '/login'));
  process.env.NEXTAUTH_URL = 'https://www.dzrracingseries.com/';
  const rule = (await config.redirects()).find(rule => rule.source === '/login');
  const host = new RegExp('^' + rule.has[0].value + '$');
  assert.match('dzrracingseries.com', host);
  assert.doesNotMatch('www.dzrracingseries.com', host);
  assert.doesNotMatch('dzrracingseriesXcom', host);
  assert.equal(rule.destination, 'https://www.dzrracingseries.com/login');
});
