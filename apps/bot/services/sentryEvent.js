/**
 * @template {import('@sentry/nextjs').Event} T
 * @param {T} event
 * @returns {T}
 */
function prepareSentryEvent(event) {
  const isConsole = event.logger === "console";
  // Additional arguments may include OAuth or payment responses.
  if (isConsole && event.extra) delete event.extra.arguments;

  const values = event.exception?.values;
  const exception = values?.length === 1 ? values[0] : undefined;
  const message = event.message;

  // Sentry titles synthetic exceptions by function name (e.g. "H" in production).
  // Keep the SDK stack and handling metadata, but title message events by value.
  if (message && exception?.mechanism?.synthetic && exception.value === message) {
    exception.type = isConsole ? "ConsoleError" : "Message";
    exception.mechanism.synthetic = false;
  }
  return event;
}

module.exports = { prepareSentryEvent };
