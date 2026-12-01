// Compatibility is explicit because some assistive tools and test harnesses
// generate synthetic events. This preference is not a security boundary.
export const INPUT_COMPATIBILITY_KEY = 'gomoku-assisted-input';
export function createInputPolicy(storage) {
  let compatible = false;
  try { storage ??= globalThis.localStorage; compatible = storage?.getItem(INPUT_COMPATIBILITY_KEY) === 'true'; } catch { /* use the default */ }
  return {
    accepts(event) { return event?.isTrusted === true || compatible; },
    get compatible() { return compatible; },
    setCompatible(value) {
      compatible = Boolean(value);
      try { storage?.setItem(INPUT_COMPATIBILITY_KEY, String(compatible)); } catch { /* applies for this page */ }
      return compatible;
    }
  };
}
