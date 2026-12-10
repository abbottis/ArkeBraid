import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { arch, platform } from 'node:os';
import {
  PASSWORD_POLICY,
  hashPassword,
  verifyPassword,
} from '../apps/server/dist/auth/password.js';

const password = randomBytes(32).toString('base64url');
const measurements = [];
let stored;
for (let index = 0; index < 3; index++) {
  const start = performance.now();
  stored = await hashPassword(password);
  measurements.push(Math.round(performance.now() - start));
}
assert.ok(
  await verifyPassword(stored, password),
  'Measured policy must verify successfully',
);
assert.ok(
  !(await verifyPassword(stored, `${password}!`)),
  'Wrong password must fail',
);
const concurrentStart = performance.now();
await Promise.all([hashPassword(password), hashPassword(password)]);
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: platform(),
      arch: arch(),
      policy: PASSWORD_POLICY,
      sequential_hash_ms: measurements,
      two_concurrent_hashes_ms: Math.round(performance.now() - concurrentStart),
      process_peak_rss_kib: process.resourceUsage().maxRSS,
      deployment_host_remeasurement_required: true,
    },
    null,
    2,
  ),
);
