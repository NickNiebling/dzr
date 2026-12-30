const failures = new WeakMap();

// Keep the browser's exact message until NextAuth has serialized the error.
// Sentry can still add the host when reporting the original exception.
const sentryFetchOptions = /** @type {const} */ ({ enhanceFetchErrorMessages: "report-only" });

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

// Only fixed labels may reach Sentry. Browser messages can otherwise contain URLs.
const transportLabels = new Map([
  ["Failed to fetch", "failed_to_fetch"],
  ["Load failed", "load_failed"],
  ["NetworkError when attempting to fetch resource.", "network_error"],
]);

function transportLabel(name, message) {
  return name === "TypeError" ? transportLabels.get(message) : undefined;
}

function classifyFetchFailure(name, message) {
  if (name === "SyntaxError") {
    return message === "Unexpected end of JSON input" ? "incomplete-json" : "invalid-json";
  }
  if (transportLabel(name, message)) return "transport";
  return "other";
}

function recordFetchFailure(error, url, origin, online, visibility) {
  const tags = fetchContextTags(url, origin, online, visibility);
  if (error instanceof Error && tags) failures.set(error, {
    ...tags,
    "fetch.failure": classifyFetchFailure(error.name, error.message),
  });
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
 * @returns {T}
 */
function prepareNextAuthFetchEvent(event, origin, online, visibility) {
  // CaptureConsole sets logger later in its scope processor. Match the exact NextAuth prefix.
  const args = event.extra?.arguments;
  if (!Array.isArray(args) || args[0] !== "[next-auth][error][CLIENT_FETCH_ERROR]") return event;

  const tags = fetchContextTags(args[3]?.url, origin, online, visibility);
  // Unrecognized endpoints still need redaction. Never downgrade them.
  const endpoint = tags?.["fetch.endpoint"].startsWith("auth-") ? tags["fetch.endpoint"] : "other";

  const message = args[2];
  const name = args[3]?.error?.name;
  const kind = classifyFetchFailure(name, message);
  // NextAuth omits the HTTP method. A session POST can also fail offline,
  // so retain the event even when a background GET is the likely cause.
  if (endpoint === "auth-session" && online === false && kind === "transport") {
    event.level = "warning";
  }

  // CaptureConsole also joins arguments into the message. JSON parser errors
  // can quote response content there even after extra.arguments is removed.
  const title = `[next-auth][error][CLIENT_FETCH_ERROR] ${endpoint} (${kind})`;
  for (const exception of event.exception?.values ?? []) {
    if (exception.mechanism?.synthetic && exception.value === event.message) exception.value = title;
  }
  event.message = title;
  event.tags = { ...event.tags, ...tags, "fetch.endpoint": endpoint, "fetch.failure": kind };
  if (endpoint === "auth-session" && kind === "transport") {
    event.tags["fetch.transport"] = transportLabel(name, message);
  }
  return event;
}

module.exports = { transportLabel, sentryFetchOptions, recordFetchFailure, fetchFailureTags, prepareNextAuthFetchEvent };
