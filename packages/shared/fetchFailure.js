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
  // CaptureConsole sets logger later in its scope processor. Match the exact NextAuth prefix.
  const args = event.extra?.arguments;
  if (!Array.isArray(args) || args[0] !== "[next-auth][error][CLIENT_FETCH_ERROR]") return event;

  const tags = fetchContextTags(args[3]?.url, origin, online, visibility);
  if (!tags || !tags["fetch.endpoint"].startsWith("auth-")) return event;

  const message = args[2];
  const name = args[3]?.error?.name;
  let kind = "other";
  if (message === "Unexpected end of JSON input") {
    kind = "incomplete-json";
  } else if (name === "SyntaxError") {
    kind = "invalid-json";
  } else if (name === "TypeError" &&
      ["Failed to fetch", "Load failed", "NetworkError when attempting to fetch resource."].includes(message)) {
    kind = "transport";
  }

  if (tags["fetch.endpoint"] === "auth-session" && online === false && kind === "transport") return null;

  // CaptureConsole also joins arguments into the message. JSON parser errors
  // can quote response content there even after extra.arguments is removed.
  const title = `[next-auth][error][CLIENT_FETCH_ERROR] ${tags["fetch.endpoint"]} (${kind})`;
  for (const exception of event.exception?.values ?? []) {
    if (exception.mechanism?.synthetic && exception.value === event.message) exception.value = title;
  }
  event.message = title;
  event.tags = { ...event.tags, ...tags, "fetch.failure": kind };
  return event;
}

module.exports = { recordFetchFailure, fetchFailureTags, prepareNextAuthFetchEvent };
