const targets = [
  `http://${process.env.API_HOST ?? '127.0.0.1'}:${process.env.API_PORT ?? 3001}/api/v1/health/live`,
  `http://${process.env.API_HOST ?? '127.0.0.1'}:${process.env.API_PORT ?? 3001}/api/v1/health/ready`,
  `http://${process.env.WORKER_HOST ?? '127.0.0.1'}:${process.env.WORKER_PORT ?? 3002}/health/live`,
  `http://${process.env.WORKER_HOST ?? '127.0.0.1'}:${process.env.WORKER_PORT ?? 3002}/health/ready`,
];
for (const target of targets) {
  const response = await fetch(target, { signal: AbortSignal.timeout(5000) });
  if (!response.ok || (await response.json()).status !== 'ok')
    throw new Error(`Health check failed: ${target} (${response.status})`);
  console.log(`OK ${target}`);
}
