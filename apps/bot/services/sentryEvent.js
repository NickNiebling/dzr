/**
 * @template {import('@sentry/nextjs').Event} T
 * @param {T} event
 * @returns {T}
 */
function prepareSentryEvent(event) {
  const isConsole = event.logger === "console";
  const args = isConsole ? event.extra?.arguments : undefined;
  // Additional arguments may include OAuth or payment responses.
  if (isConsole && event.extra) delete event.extra.arguments;

  const values = event.exception?.values;
  const exception = values?.length === 1 ? values[0] : undefined;
  const message = event.message;
  if (!message || (values?.length && !exception?.mechanism?.synthetic)) return event;

  // CaptureConsole also joins arguments into the message before beforeSend runs.
  if (Array.isArray(args) && args.length > 1 && typeof args[0] === "string" && args[0].trim()) {
    event.message = args[0];
  }

  // Sentry titles synthetic exceptions by function name (e.g. "H" in production).
  // Keep the SDK stack and handling metadata, but title message events by value.
  if (exception?.mechanism?.synthetic && exception.value === message) {
    exception.type = isConsole ? "ConsoleError" : "Message";
    exception.value = event.message;
    exception.mechanism.synthetic = false;
  }
  return event;
}

module.exports = { prepareSentryEvent };
