// Test-only provider faults; production startup never imports this module.
import { DeterministicMockProvider, ProviderError } from '@agentflow/ai';
import { createLogger, parseEnvironment, workerEnvironmentSchema } from '@agentflow/config';
import { startWorker } from '../../apps/worker/dist/worker.js';
class FaultProvider extends DeterministicMockProvider {
  attempts = 0;
  async respond(request) {
    this.attempts++;
    if (process.env.TEST_FAULT === 'hang' && request.agent === 'CRM') {
      console.log('TEST_PROVIDER_STARTED');
      await new Promise((_, reject) =>
        request.signal.addEventListener(
          'abort',
          () => reject(new ProviderError('EXECUTION_TIMEOUT')),
          { once: true },
        ),
      );
    }
    if (process.env.TEST_FAULT === 'rate-limit' && this.attempts === 1)
      throw new ProviderError('PROVIDER_REQUEST_FAILED', true, 20);
    const result = await super.respond(request);
    if (process.env.TEST_FAULT === 'invalid')
      return { ...result, calls: [], output: { unrecognized: true } };
    return result;
  }
}
const runtime = await startWorker(
  parseEnvironment(workerEnvironmentSchema, process.env),
  createLogger('fault-worker', 'silent'),
  new FaultProvider(),
);
process.on('SIGTERM', () => void runtime.close().then(() => process.exit(0)));
