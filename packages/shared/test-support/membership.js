const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { loadCommonJs } = require('../../../apps/bot/services/test-support/verification');

function compile(file) {
  return ts.transpileModule(readFileSync(path.resolve(__dirname, '../../../app', file + '.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

const offer = loadCommonJs(compile('lib/membershipOffer'), {
  '../../packages/shared/paymentYears.js': require('../paymentYears'),
  '../../packages/shared/membershipWindow.js': require('../membershipWindow'),
});
const coverage = compile('api/membership/coverage');
const sync = compile('api/membership/syncPaidMembership');

// Exercise the real coverage query and membership writes against the test's payment documents.
function membershipModules(db, docs, roles) {
  const adminDb = {
    runTransaction: run => run({ get: ref => ref.get(), set: (ref, ...args) => ref.set(...args) }),
    collection(name) {
      if (name !== 'payments') return db.collection(name);
      const filters = [];
      return {
        where(key, op, value) {
          if (op !== '==') throw new Error('Unsupported operator');
          filters.push(p => p[key] === value);
          return this;
        },
        select() { return this; },
        get: async () => ({ docs: [...docs].filter(([key, p]) => key.startsWith('payments/') && filters.every(f => f(p)))
          .map(([key, p]) => ({ id: key.split('/')[1], data: () => p })) }),
      };
    },
  };
  const reader = loadCommonJs(coverage, { '@/app/utils/firebaseAdminConfig': { adminDb }, '@/app/lib/membershipOffer': offer });
  return {
    '@/app/api/membership/coverage': reader,
    '@/app/api/membership/syncPaidMembership': loadCommonJs(sync, {
      './coverage': reader,
      '@/app/utils/discordRoleSync': roles,
      '@/app/lib/ensureCoachProfile': { ensureDefaultCoachProfile: async () => {} },
    }),
  };
}

module.exports = { membershipModules, offer, compile };
