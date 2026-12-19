const test = require("node:test");
const assert = require("node:assert/strict");
const { formatSubscriptionReport } = require("./membershipSubscriptionReport");

test("a quiet run posts nothing", () => {
  assert.equal(formatSubscriptionReport({ synced: 4, failed: 0, events: [] }), "");
  assert.equal(formatSubscriptionReport(undefined), "");
});

test("the report lists what the job did, one line per event", () => {
  const text = formatSubscriptionReport({
    failed: 1,
    events: [
      { kind: "activated", fullName: "Rider One", amountDkk: 50 },
      { kind: "chargeCreated", fullName: "Rider Two", amountDkk: 100, year: 2028, due: "2028-01-01" },
      { kind: "captureFailed", fullName: "", amountDkk: 20, year: 2027 },
      { kind: "unknown", fullName: "Ignored" },
    ],
  });
  assert.equal(text, [
    "**Membership subscriptions**",
    "✅ New subscription: Rider One (50 DKK a year)",
    "🗓️ Charge created: Rider Two, 100 DKK for 2028, due 2028-01-01",
    "⚠️ Capture failed: Unknown member, 20 DKK for 2027. Membership is granted; capture it in the Vipps portal.",
    "1 subscription(s) could not be synced; see Sentry.",
  ].join("\n"));
});

test("a run where only syncing failed still reports it", () => {
  assert.equal(formatSubscriptionReport({ failed: 2, events: [] }), "**Membership subscriptions**\n2 subscription(s) could not be synced; see Sentry.");
});
