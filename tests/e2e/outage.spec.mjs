import { test, expect } from '@playwright/test';
import { client } from './support.mjs';

test('Mongo outage returns readiness failure while liveness remains healthy', async () => {
  test.skip(!process.env.E2E_OUTAGE, 'The runner stops the isolated MongoDB service for this check.');
  const api = await client();
  try {
    const liveness = await api.get('/api/Version/health');
    expect(liveness.status()).toBe(200);
    expect(await liveness.json()).toMatchObject({ status: 'Healthy' });
    const readiness = await api.get('/api/Version/ready');
    expect(readiness.status()).toBe(503);
    expect(await readiness.json()).toMatchObject({ status: 'Database unavailable' });
  } finally {
    await api.dispose();
  }
});
