const test = require("node:test");
const assert = require("node:assert/strict");
const { fakeDb } = require("./announcer/testDb");
const { COLLECTION } = require("./onboardingDm");
const { onboardingContext } = require("./onboardingContext");
const { visibleMessagesToInput, createStatelessResponse } = require("./coachLlm");
const { recentConversation, fulfillmentUserContent, FULFILLMENT_INSTRUCTIONS, parseFulfillment } = require("./toolFulfillment");

const minute = 60000;
const now = Date.parse("2026-10-29T11:06:00Z");
const step = "link_zwift_id_channel";
const sentAt = new Date(now - 6 * minute);

function load(doc, getStatus = () => ({ nextStep: step })) {
  const db = fakeDb();
  if (doc) db.docs.set(`${COLLECTION}/42`, doc);
  return onboardingContext(db, "42", 30 * minute, getStatus, now);
}

test("only delivered, fresh steps trigger a status lookup", async () => {
  let reads = 0;
  for (const doc of [
    undefined,
    { lastBotDmAt: sentAt, reminders: { [step]: { lastAt: sentAt } } },
    { steps: { [step]: { dmFailedAt: sentAt } } },
    { steps: { [step]: { sentAt: now - 30 * minute } } },
  ]) {
    assert.equal(await load(doc, () => { reads++; }), null);
  }
  assert.equal(reads, 0);
});

test("use the newest delivery only if still current, tolerate unavailable metadata", async () => {
  const doc = {
    steps: { [step]: { sentAt } },
    reminders: { connect_intervals: { sentAt: { toMillis: () => now } } },
  };
  assert.equal(await load(doc), null);
  assert.match((await load(doc, () => ({ nextStep: "connect_intervals" }))).content, /\/coach.*intervals\.icu/);
  assert.equal(await load(doc, () => ({ nextStep: "done" })), null);
  const unavailable = () => { throw new Error("offline"); };
  assert.equal(await load(doc, unavailable), null);
  assert.equal(await onboardingContext({ collection: unavailable }, "42", 30 * minute, unavailable), null);
});

for (const [userText, args, expected] of [
  ["Mads Jensen", { searchterm: "Mads Jensen" }, true],
  ["Mads Jensen [DZR]", { searchterm: "Mads Jensen" }, true],
  ["M. Jensen eller Mads Jensen", { searchterm: "Mads Jensen" }, true],
  ["1234567", { zwiftid: "1234567" }, true],
  ["What is the membership fee?", { searchterm: "membership fee" }, false],
]) {
  test(`Zwift request six minutes ago reaches fulfillment for: ${userText}`, async () => {
    const background = await load({ steps: { [step]: { sentAt } } });
    const input = visibleMessagesToInput([background, { role: "user", content: userText }]);
    const content = fulfillmentUserContent({
      context: recentConversation(input), userText, name: "my_zwiftid", args,
      description: "Link the member's Zwift ID by number or by searching their name, subject to confirmation.",
    });
    assert.match(content, /last requirement for verification/);
    assert.ok(content.includes(sentAt.toISOString()));
    assert.ok(content.includes(`User message:\n${userText}`));
    assert.match(content, /my_zwiftid with searchterm.*my_zwiftid with zwiftid/);
    assert.match(content, /current request takes priority/);

    if (process.env.RUN_ONBOARDING_EVAL === "1") {
      const OpenAI = require("openai");
      const response = await createStatelessResponse(new OpenAI(), {
        instructions: FULFILLMENT_INSTRUCTIONS, input: [{ role: "user", content }],
        tools: [], allowTools: false, model: process.env.CLUB_ASSISTANT_MODEL || "gpt-6-luna",
      });
      assert.equal(parseFulfillment(response.text), expected);
    }
  });
}

test("a delivered /join reminder refreshes an older Zwift request", async () => {
  const nextStep = "link_zwift_id_join";
  const background = await load({
    steps: { [nextStep]: { sentAt: now - 60 * minute } },
    reminders: { [nextStep]: { sentAt, lastAt: now } },
  }, () => ({ nextStep }));
  assert.ok(background.content.includes(sentAt.toISOString()));
  assert.match(background.content, /already paid.*finish \/join/);
  assert.match(background.content, /my_zwiftid with searchterm.*my_zwiftid with zwiftid/);
  assert.ok(background.content.length <= 600, "full context fits in the fulfillment history");
});

test("other steps explain the current guidance without suggesting a Zwift lookup", async () => {
  for (const [nextStep, expected] of [
    ["meet_verification", /required for verification: Account age/],
    ["connect_intervals", /already a club member.*optional.*\/coach.*intervals\.icu/],
    ["become_club_member", /already verified.*Optional: become a paid club member.*club_overview/],
  ]) {
    const status = { nextStep, missingCriteria: ["Account age"] };
    const background = await load({ steps: { [nextStep]: { sentAt } } }, () => status);
    assert.match(background.content, expected);
    assert.doesNotMatch(background.content, /my_zwiftid/);
    if (nextStep !== "meet_verification") assert.doesNotMatch(background.content, /Account age/);
  }
});

test("a role mismatch distinguishes recorded payment from a role without matching payment", async () => {
  const nextStep = "club_role_pending";
  for (const paidClubMember of [true, false]) {
    const status = { nextStep, paidClubMember, clubRole: !paidClubMember };
    const background = await load({ steps: { [nextStep]: { sentAt } } }, () => status);
    assert.match(background.content, paidClubMember ? /Payment is recorded/ : /no matching payment/);
    assert.match(background.content, /Do not send them to \/join again/);
  }
});
