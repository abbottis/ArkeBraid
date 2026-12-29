import { defineAgent } from 'eve';
import { mockModel } from 'eve/evals';
import { arkebraidScenario } from './mock-scenario.js';

export default defineAgent({
  description:
    'Local Eve recipe fixture: works one ArkeBraid task through the verified OpenAPI connection.',
  model: mockModel({
    modelId: 'arkebraid-eve-recipe-mock',
    respond: arkebraidScenario,
  }),
});
