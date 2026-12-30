import { expect, request } from '@playwright/test';

export const app = process.env.NERDHUB_E2E_URL ?? 'https://app.nerdhub.test:8443';
export const production = process.env.NERDHUB_E2E_PRODUCTION_URL ?? 'https://production:8443';
export const appVersion = process.env.E2E_APP_VERSION ?? 'e2e-build';
export const identity = 'https://fixtures';
export const botToken = 'fixture-bot-token';
export const firstSteamId = '76561198000000001';
export const secondSteamId = '76561198000000002';
export const firstDiscordId = '100000000000000001';
export const secondDiscordId = '100000000000000002';
export const coverPng = {
  name: 'cover.png', mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQI12N0a9ryn4GBgYGJAQoAJXoCf5fo1zkAAAAASUVORK5CYII=', 'base64'),
};

export async function client(baseURL = app, token) {
  return request.newContext({
    baseURL,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: token ? { Authorization: `Bearer ${token}` } : {},
    timeout: 10_000,
  });
}

export async function waitForApp(url = app) {
  const api = await client(url);
  try {
    await expect.poll(async () => {
      try { return (await api.get('/api/Version/health')).status(); }
      catch { return 0; }
    }, { message: `Waiting for ${url}`, timeout: 30_000 }).toBe(200);
  } finally {
    await api.dispose();
  }
}

export async function restrictNetwork(context, extraOrigins = []) {
  const origins = new Set([new URL(app).origin, new URL(identity).origin, ...extraOrigins]);
  await context.route('**/*', route =>
    origins.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
}

export async function answerConfirmation(page, answer, description) {
  const dialog = page.getByRole('dialog', { name: 'Are You Sure?', exact: true });
  await expect(dialog).toHaveAccessibleDescription(description);
  await expect(dialog.getByRole('button', { name: 'No', exact: true })).toBeFocused();
  if (answer === 'Escape') await page.keyboard.press('Escape');
  else await dialog.getByRole('button', { name: answer, exact: true }).click();
  await expect(dialog).toBeHidden();
}

export async function signIn(page, role) {
  await page.goto(`${app}/api/session/login`);
  await expect(page.getByRole('heading', { name: 'Fixture sign-in' })).toBeVisible();
  await page.getByRole('button', { name: `Sign in as ${role}` }).click();
  await expect(page).toHaveURL(`${app}/`);
  // Let the layout establish the antiforgery cookie before requesting a token for API calls.
  await expect(page.locator('#site-nav a[href="/profile"]')).toBeAttached();
  const session = await page.request.get('/api/session');
  await expect(session).toBeOK();
  const profile = await session.json();
  expect(profile.user).toMatchObject({ username: `fixture-${role}`, isAdmin: role === 'admin' });
  expect(profile.csrfToken).toBeTruthy();
  return profile.csrfToken;
}

export function query(path, entries = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      params.append(key, String(item));
    }
  }
  return params.size ? `${path}?${params}` : path;
}
