#!/usr/bin/env node
/**
 * Run the site locally against the Vipps MobilePay *test* environment.
 *
 * Reads VIPPS_* test keys from .env.vipps-test.local (git-ignored) and starts `next dev` with them
 * as process variables, which take precedence over .env.development.local and .env.local. Your
 * normal env files are left untouched. Firestore is still the project's real database.
 *
 *   node scripts/dev-vipps-test.js
 */
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const file = path.resolve(__dirname, "..", ".env.vipps-test.local");
if (!fs.existsSync(file)) {
  console.error("Missing .env.vipps-test.local. Add VIPPS_BASE_URL=https://apitest.vipps.no and the test keys from the Vipps portal.");
  process.exit(1);
}
for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
  const i = line.indexOf("=");
  if (i > 0 && !line.trim().startsWith("#")) process.env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
}
if (!/apitest\.vipps\.no/.test(process.env.VIPPS_BASE_URL || "")) {
  console.error("VIPPS_BASE_URL in .env.vipps-test.local must point at apitest.vipps.no.");
  process.exit(1);
}
const child = spawn("npm run dev", { stdio: "inherit", shell: true, env: process.env });
child.on("exit", (code) => process.exit(code ?? 0));
