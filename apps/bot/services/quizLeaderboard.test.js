const test = require("node:test");
const assert = require("node:assert/strict");

const {
  formatLeaderboard,
  formatScoreChange,
  loadLeaderboard,
  pointsFor,
  recordQuizGuess,
  sortScores,
  yourRankLine,
} = require("./quizLeaderboard");

function memoryDb() {
  const docs = new Map();
  return {
    collection() {
      return {
        doc(id) {
          return {
            async get() {
              const data = docs.get(id);
              return { exists: data != null, id, data: () => data };
            },
            async set(patch, options) {
              const prev = options?.merge && docs.has(id) ? { ...docs.get(id) } : {};
              const next = { ...prev };
              for (const [key, value] of Object.entries(patch)) {
                next[key] = value && value.__inc != null ? (Number(next[key]) || 0) + value.__inc : value;
              }
              docs.set(id, next);
            },
          };
        },
        async get() {
          return {
            docs: [...docs.entries()].map(([id, data]) => ({ id, data: () => data })),
          };
        },
      };
    },
  };
}

const FieldValue = { increment: (n) => ({ __inc: n }) };

test("a correct guess is +1 and a wrong guess is −1, and the total can go negative", async () => {
  assert.equal(pointsFor(true), 1);
  assert.equal(pointsFor(false), -1);

  const db = memoryDb();
  const deps = { db, FieldValue };
  const first = await recordQuizGuess({ userId: "111", correct: false }, deps);
  assert.equal(first.score, -1);
  assert.equal(first.delta, -1);
  assert.equal(first.wrong, 1);

  const second = await recordQuizGuess({ userId: "111", correct: true }, deps);
  assert.equal(second.score, 0);
  assert.equal(second.correct, 1);
  assert.equal(second.wrong, 1);
  assert.equal(formatScoreChange(second.score, second.delta), "Score: **0** (+1)");
  assert.equal(formatScoreChange(-1, -1), "Score: **-1** (−1)");
});

test("the board ranks by score, then by correct guesses", async () => {
  const db = memoryDb();
  const deps = { db, FieldValue };
  await recordQuizGuess({ userId: "low", correct: false }, deps);
  await recordQuizGuess({ userId: "mid", correct: true }, deps);
  await recordQuizGuess({ userId: "mid", correct: false }, deps);
  await recordQuizGuess({ userId: "high", correct: true }, deps);
  await recordQuizGuess({ userId: "high", correct: true }, deps);

  const ranked = sortScores(await loadLeaderboard(deps));
  assert.deepEqual(ranked.map((entry) => entry.userId), ["high", "mid", "low"]);
  assert.deepEqual(ranked.map((entry) => entry.score), [2, 0, -1]);

  const board = formatLeaderboard(ranked, { limit: 2, highlightUserId: "low" });
  assert.match(board, /^🥇 <@high> — \*\*2\*\*\n🥈 <@mid> — \*\*0\*\*/);
  assert.match(board, /🥉 <@low> — \*\*-1\*\*/);
  assert.equal(yourRankLine(ranked, "low"), "You are **3rd** with **-1** (0 correct, 1 wrong).");
  assert.equal(yourRankLine(ranked, "new"), "You have no score yet — guess on the next quiz.");
  assert.equal(formatLeaderboard([]), null);
});

test("/quiz_leaderboard is a member command", () => {
  const commands = require("../commands/slashCommands");
  const command = commands.find((entry) => entry.name === "quiz_leaderboard");
  assert.ok(command);
  assert.equal(command.default_member_permissions, undefined);
  assert.match(command.description, /\+1/);
});
