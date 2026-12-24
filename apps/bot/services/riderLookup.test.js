const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");
const { fetchRiderByZwiftId } = require("./riderLookup");

test("only an explicit missing rider becomes an empty lookup", async (t) => {
  const get = t.mock.method(axios, "get", async () => ({ data: { name: "Rider" } }));
  assert.deepEqual(await fetchRiderByZwiftId(42), { name: "Rider" });

  const response = { status: 404, data: { error: "Rider not found" } };
  get.mock.mockImplementation(async () => { throw Object.assign(new Error("HTTP"), { response }); });
  assert.equal(await fetchRiderByZwiftId(42), null);
  response.data = {};
  await assert.rejects(fetchRiderByZwiftId(42), /HTTP/);
  response.status = 500;
  await assert.rejects(fetchRiderByZwiftId(42), /HTTP/);
});
