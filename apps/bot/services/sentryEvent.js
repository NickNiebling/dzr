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

// DZR-1X originates in an Obscura runtime. Keep mixed stacks and ordinary browser errors.
/** @param {import('@sentry/nextjs').Event} event */
function isObscuraRejection(event) {
  const values = event.exception?.values;
  if (values?.length !== 1) return false;
  const error = values[0];
  if (error.type !== "TypeError" ||
      error.value !== "Cannot read properties of undefined (reading 'toLowerCase')" ||
      error.mechanism?.type !== "auto.browser.global_handlers.onunhandledrejection") return false;

  const files = error.stacktrace?.frames?.map(frame => frame.filename);
  return Boolean(files?.includes("ext:core/01_core.js") &&
    files.includes("<obscura:bootstrap>") &&
    files.includes("<script>") &&
    files.every(file => file === "<script>" || file === "<obscura:bootstrap>" || file === "ext:core/01_core.js"));
}

module.exports = { prepareSentryEvent, isObscuraRejection };
