import { defineEvalConfig } from 'eve/evals';

const config = defineEvalConfig({
  maxConcurrency: 1,
  timeoutMs: 180_000,
});

export default config;
