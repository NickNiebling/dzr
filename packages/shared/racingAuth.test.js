const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const { loadCommonJs } = require('../../apps/bot/services/test-support/verification');

test('DZR-1B waits for Firebase, unsubscribes on logout and subscribes again after login', () => {
  const source = readFileSync(require.resolve('../../components/ZRL/ZRL.tsx'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: 'ZRL.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const auth = { currentUser: null };
  const events = [];
  const effects = [];
  let onError;
  let index;
  let signInFailed = false;
  // Run the real component effects with injected Firebase and no browser or network.
  const ZRL = loadCommonJs(outputText, {
    react: {
      useContext: () => ({ ...auth, signInFailed }),
      useState: initial => [initial, () => {}],
      useEffect(run, deps) {
        const slot = index++;
        const previous = effects[slot];
        if (previous && deps.every((value, i) => value === previous.deps[i])) return;
        previous?.cleanup?.();
        effects[slot] = { deps, cleanup: run() };
      },
    },
    'react/jsx-runtime': require('react/jsx-runtime'),
    '@/components/auth/AuthContext': {},
    '@/app/utils/firebaseConfig': { auth },
    '@/apps/bot/services/recurringError': { reportRecurringError: key => events.push(key) },
    'firebase/firestore': {
      collection: (_, name) => name,
      onSnapshot(name, next, error) {
        events.push(name);
        onError = error;
        return () => events.push('unsubscribe');
      },
    },
    '@chakra-ui/react': {}, '@chakra-ui/icons': {}, 'next/link': {},
    './ZRLRider': {}, './ZRLRiderEditDelete': {},
  }, { fetch: async () => ({ ok: true, json: async () => ({ roles: [] }) }) }).default;
  const render = () => { index = 0; ZRL(); };
  render();
  signInFailed = true;
  render();
  assert.deepEqual(events, []);
  signInFailed = false;
  auth.currentUser = { uid: 'first' };
  render();
  render();
  assert.deepEqual(events, ['riders']);
  auth.currentUser = null;
  onError({ code: 'permission-denied' });
  render();
  assert.deepEqual(events, ['riders', 'unsubscribe']);
  auth.currentUser = { uid: 'second' };
  render();
  onError({ code: 'permission-denied' });
  assert.deepEqual(events, ['riders', 'unsubscribe', 'riders', 'riders.listen']);
  effects.forEach(effect => effect.cleanup?.());
});
