const test = require("node:test");
const assert = require("node:assert/strict");
const { previewDm } = require("./onboardingCommands");

test("previews defer the intro until the first eligible onboarding step", async () => {
  const expected = {
    join: ["join"],
    fresh_unpaid: ["link_zwift_id_channel"],
    verified_not_paid: ["intro", "become_club_member"],
    paid_no_zwift: ["intro", "link_zwift_id_join"],
    done: [],
  };
  for (const [preset, keys] of Object.entries(expected)) {
    assert.deepEqual((await previewDm(preset, "42")).keys, keys, preset);
  }
});
