import assert from 'node:assert/strict';
import {
  OpenAIProvider,
  createOpenAIClient,
  prompts,
  resultSchemas,
  toolInputs,
} from '@agentflow/ai';
if (process.env.RUN_OPENAI_SMOKE !== 'true')
  throw new Error(
    'Live API smoke is disabled. Explicitly set RUN_OPENAI_SMOKE=true to allow a billed synthetic request.',
  );
if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL)
  throw new Error('OPENAI_API_KEY and an explicitly selected OPENAI_MODEL are required');
const provider = new OpenAIProvider(createOpenAIClient(process.env.OPENAI_API_KEY));
const signal = AbortSignal.timeout(60000);
const productId = '11111111-1111-4111-8111-111111111111';
let state;
let results = [];
let used = 0;
let calls = 0;
for (let turn = 0; turn < 4; turn++) {
  const response = await provider.respond({
    agent: 'SALES',
    model: process.env.OPENAI_MODEL,
    system: prompts.SALES,
    data: {
      text: 'Please quote 2 x DEMO-001.',
      senderEmail: 'fictional@customer.example',
      untrustedContent: [],
      handoffs: {},
    },
    results,
    state,
    maxOutputTokens: 512,
    signal,
  });
  used += response.usage.inputTokens + response.usage.outputTokens;
  if (used > 20000) throw new Error('Smoke token budget exceeded');
  state = response.state;
  results = [];
  for (const call of response.calls) {
    calls++;
    if (calls > 4) throw new Error('Smoke tool-call budget exceeded');
    if (call.name === 'searchProducts') {
      toolInputs.searchProducts.parse(call.input);
      results.push({
        id: call.id,
        name: call.name,
        result: {
          products: [{ id: productId, sku: 'DEMO-001', name: 'Fictional demo item', unit: 'unit' }],
        },
      });
    } else if (call.name === 'checkInventory') {
      assert.equal(toolInputs.checkInventory.parse(call.input).productId, productId);
      results.push({
        id: call.id,
        name: call.name,
        result: { productId, status: 'AVAILABLE', availableQuantity: '100' },
      });
    } else throw new Error('Unexpected tool requested');
  }
  if (!response.calls.length) {
    const result = resultSchemas.SALES.parse(response.output);
    assert.ok(calls > 0);
    assert.equal(result.items[0]?.productId, productId);
    assert.equal(result.items[0]?.quantity, '2');
    console.log(
      `PASS opt-in live Responses function-calling/structured-output smoke; ${used} reported tokens; no database writes or messages sent.`,
    );
    process.exit(0);
  }
}
throw new Error('Live smoke did not complete within its call budget');
