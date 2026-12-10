import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { hash, verify, argon2id } from 'argon2';

// Capability measurement only. P1.3 selects production policy on the target host.
const options = {
  type: argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};
const started = performance.now();
const encoded = await hash('arkebraid-local-capability-check', options);
assert.equal(await verify(encoded, 'arkebraid-local-capability-check'), true);
assert.equal(await verify(encoded, 'different-fixture'), false);
assert.ok(encoded.startsWith('$argon2id$'));
console.log(
  JSON.stringify({
    check: 'argon2id native hash/verify',
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    memoryKiB: options.memoryCost,
    iterations: options.timeCost,
    parallelism: options.parallelism,
    hashAndTwoVerificationsMs: Math.round(performance.now() - started),
    processRssMiB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    productionPolicyValidated: false,
  }),
);
