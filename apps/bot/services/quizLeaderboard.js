/**
 * Zwift route quiz scores. One guess per quiz: correct is +1, wrong is −1.
 * Scores can go negative. One club, one board, keyed by Discord user id.
 */
const shared = require("../constants.json");

const COLLECTION = shared.firestore.quizLeaderboard || "quiz_leaderboard";

function pointsFor(correct) {
  return correct ? 1 : -1;
}

function sortScores(entries) {
  return [...entries].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if ((b.correct || 0) !== (a.correct || 0)) return (b.correct || 0) - (a.correct || 0);
    return String(a.userId).localeCompare(String(b.userId));
  });
}

function formatScoreChange(score, delta) {
  const signed = delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`;
  return `Score: **${score}** (${signed})`;
}

/**
 * Top of the board. Returns null when nobody has a score yet.
 * highlightUserId adds that rider's line when they sit outside the top.
 */
function formatLeaderboard(entries, { limit = 10, highlightUserId = null } = {}) {
  const ranked = sortScores(entries).filter((entry) => entry.userId);
  if (ranked.length === 0) return null;

  const medal = (place) => (place === 1 ? "🥇" : place === 2 ? "🥈" : place === 3 ? "🥉" : `${place}.`);
  const line = (entry, place) => `${medal(place)} <@${entry.userId}> — **${entry.score}**`;
  const shown = ranked.slice(0, limit);
  const lines = shown.map((entry, index) => line(entry, index + 1));

  if (highlightUserId) {
    const index = ranked.findIndex((entry) => entry.userId === String(highlightUserId));
    if (index >= limit) lines.push(`…\n${line(ranked[index], index + 1)}`);
  }

  return lines.join("\n");
}

function yourRankLine(entries, userId) {
  const ranked = sortScores(entries);
  const index = ranked.findIndex((entry) => entry.userId === String(userId));
  if (index < 0) return "You have no score yet — guess on the next quiz.";
  const entry = ranked[index];
  const place = index + 1;
  return `You are **${place}${ordinal(place)}** with **${entry.score}** (${entry.correct || 0} correct, ${entry.wrong || 0} wrong).`;
}

function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  switch (n % 10) {
    case 1: return "st";
    case 2: return "nd";
    case 3: return "rd";
    default: return "th";
  }
}

function firestoreDeps(deps = {}) {
  if (deps.db) return deps;
  const { db } = require("./firebase");
  const { FieldValue } = require("firebase-admin/firestore");
  return { db, FieldValue };
}

async function recordQuizGuess({ userId, correct }, deps) {
  const { db, FieldValue } = firestoreDeps(deps);
  const id = String(userId || "").trim();
  if (!id) throw new Error("Quiz score needs a user id");

  const delta = pointsFor(Boolean(correct));
  const ref = db.collection(COLLECTION).doc(id);
  await ref.set({
    userId: id,
    score: FieldValue.increment(delta),
    correct: FieldValue.increment(correct ? 1 : 0),
    wrong: FieldValue.increment(correct ? 0 : 1),
    updatedAt: new Date().toISOString(),
  }, { merge: true });

  const snap = await ref.get();
  const data = snap.data() || {};
  return {
    userId: id,
    score: Number(data.score) || 0,
    correct: Number(data.correct) || 0,
    wrong: Number(data.wrong) || 0,
    delta,
  };
}

async function loadLeaderboard(deps) {
  const { db } = firestoreDeps(deps);
  const snap = await db.collection(COLLECTION).get();
  return snap.docs.map((doc) => {
    const data = doc.data() || {};
    return {
      userId: String(data.userId || doc.id),
      score: Number(data.score) || 0,
      correct: Number(data.correct) || 0,
      wrong: Number(data.wrong) || 0,
    };
  });
}

module.exports = {
  COLLECTION,
  pointsFor,
  sortScores,
  formatScoreChange,
  formatLeaderboard,
  yourRankLine,
  recordQuizGuess,
  loadLeaderboard,
};
