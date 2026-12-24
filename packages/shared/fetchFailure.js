const failures = new WeakMap();

function fetchContextTags(url, origin, online, visibility) {
  if (typeof url !== "string") return;
  let endpoint = "other";
  try {
    const target = new URL(url, origin);
    if (target.origin !== origin) endpoint = "external";
    else if (target.pathname === "/api/auth/session") endpoint = "auth-session";
    else if (target.pathname === "/api/auth/csrf") endpoint = "auth-csrf";
    else if (target.pathname === "/api/auth/providers") endpoint = "auth-providers";
    else if (target.pathname === "/api/membership/settings") endpoint = "membership-settings";
  } catch {
    return;
  }

  return {
    "fetch.endpoint": endpoint,
    "fetch.online": String(online),
    "fetch.visibility": visibility,
  };
}

function recordFetchFailure(error, url, origin, online, visibility) {
  const tags = fetchContextTags(url, origin, online, visibility);
  if (error instanceof Error && tags) failures.set(error, tags);
}

function fetchFailureTags(error) {
  return failures.get(error);
}

/**
 * NextAuth v4 logs serialized fetch errors, so they cannot be matched by
 * exception identity. Read the console arguments before Sentry strips them.
 * @template {import('@sentry/nextjs').Event} T
 * @param {T} event
 * @param {string} origin
 * @param {boolean} online
 * @param {string} visibility
 * @returns {T | null}
 */
function prepareNextAuthFetchEvent(event, origin, online, visibility) {
  const args = event.extra?.arguments;
  if (event.logger !== "console" || !Array.isArray(args) || args[0] !== "[next-auth][error][CLIENT_FETCH_ERROR]") return event;

  const tags = fetchContextTags(args[3]?.url, origin, online, visibility);
  if (!tags || !tags["fetch.endpoint"].startsWith("auth-")) return event;

  // An offline session check cannot succeed. Keep online failures, JSON/HTTP
  // errors and sign-in-related requests visible; they may indicate a real outage.
  if (tags["fetch.endpoint"] === "auth-session" && online === false &&
      ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."].includes(args[2])) return null;

  event.tags = { ...event.tags, ...tags };
  return event;
}

module.exports = { recordFetchFailure, fetchFailureTags, prepareNextAuthFetchEvent };
