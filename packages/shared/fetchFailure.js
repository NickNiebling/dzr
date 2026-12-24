const failures = new WeakMap();

function recordFetchFailure(error, url, origin, online, visibility) {
  if (!(error instanceof Error) || typeof url !== "string") return;
  let endpoint = "other";
  try {
    const target = new URL(url, origin);
    if (target.origin !== origin) endpoint = "external";
    else if (target.pathname === "/api/auth/session") endpoint = "auth-session";
    else if (target.pathname === "/api/membership/settings") endpoint = "membership-settings";
  } catch {
    return;
  }

  failures.set(error, {
    "fetch.endpoint": endpoint,
    "fetch.online": String(online),
    "fetch.visibility": visibility,
  });
}

function fetchFailureTags(error) {
  return failures.get(error);
}

module.exports = { recordFetchFailure, fetchFailureTags };
