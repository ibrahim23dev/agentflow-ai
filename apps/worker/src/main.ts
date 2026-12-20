import {
  createLogger,
  loadEnvironment,
  parseEnvironment,
  workerEnvironmentSchema,
} from '@agentflow/config';
import { startWorker } from './worker.js';

try {
  loadEnvironment();
  const env = parseEnvironment(workerEnvironmentSchema, process.env);
  const logger = createLogger('worker', env.LOG_LEVEL);
  const runtime = await startWorker(env, logger);
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      const deadline = setTimeout(() => {
        logger.error({ code: 'SHUTDOWN_TIMEOUT' }, 'Worker shutdown timed out');
        process.exit(1);
      }, 15000);
      deadline.unref();
      void runtime
        .close()
        .then(() => {
          clearTimeout(deadline);
          process.exit(0);
        })
        .catch(() => {
          clearTimeout(deadline);
          process.exit(1);
        });
    });
} catch {
  createLogger('worker').fatal(
    { code: 'STARTUP_FAILED' },
    'Worker startup failed; check configuration and service availability',
  );
  process.exit(1);
}
