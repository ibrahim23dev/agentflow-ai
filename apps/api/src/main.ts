import { createLogger } from '@agentflow/config';
import type { ApiEnvironment } from '@agentflow/config';
import { createApplication } from './bootstrap.js';
import { ENV } from './infrastructure/runtime.module.js';

try {
  const app = await createApplication();
  const env = app.get<ApiEnvironment>(ENV);
  await app.listen(env.API_PORT, env.API_HOST);
} catch {
  createLogger('api').fatal(
    { code: 'STARTUP_FAILED' },
    'API startup failed; check configuration and service availability',
  );
  process.exit(1);
}
