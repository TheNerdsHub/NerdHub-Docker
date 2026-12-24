import { test, expect } from '@playwright/test';
import { production } from './support.mjs';

test('the packaged converter serves a real AVIF through the app', async ({ request }) => {
  const image = Buffer.from('http://fixtures:8090/cover.png').toString('base64url');
  const response = await request.get(production + '/images/unsafe/format:avif/' + image);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('image/avif');
  expect((await response.body()).subarray(4, 12).toString('ascii')).toBe('ftypavif');
  const tiny = Buffer.from('http://fixtures:8090/tiny.png').toString('base64url');
  const fallback = await request.get(production + '/images/unsafe/format:avif/' + tiny);
  expect(fallback.status()).toBe(200);
  expect(fallback.headers()['content-type']).toContain('image/png');
  expect((await fallback.body()).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
});
