import { test, expect } from '@playwright/test';
import { app, identity, restrictNetwork } from './support.mjs';

test('profile reads the ID-token image and settings link across fresh sessions', async ({ page, context }) => {
  await restrictNetwork(context);
  await page.setViewportSize({ width: 375, height: 667 });
  const change = page.getByRole('link', { name: 'Change Picture' });
  const image = page.locator('.identity img');
  const fallback = page.locator('.identity .initials');
  const avatarRequests = [];
  page.on('request', request => {
    if (request.url().startsWith(identity + '/avatar/')) avatarRequests.push(request);
  });
  const login = async (variant, role = 'member') => {
    await page.goto('/api/session/login?returnUrl=%2Fprofile');
    await page.getByLabel('Profile picture').selectOption(variant);
    await page.getByRole('button', { name: 'Sign in as ' + role }).click();
    await expect(page).toHaveURL(app + '/profile');
    await expect(change).toHaveAttribute('href', identity + '/if/user/#/settings');
    await expect(change).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByText('Sign out of NerdHub and back in to refresh.')).toBeVisible();
    const session = await (await page.request.get('/api/session')).json();
    expect(session.user.isAdmin).toBe(role === 'admin');
    return session.user;
  };
  const logout = async () => {
    await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
    await expect(page).toHaveURL(app + '/');
  };

  expect((await login('first')).avatar).toBe(identity + '/avatar/first.png');
  await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(64);
  await expect(fallback).toHaveCount(0);
  expect(avatarRequests[0].headers().referer).toBeUndefined();
  const tab = context.waitForEvent('page');
  await change.click();
  const settings = await tab;
  await expect(settings.getByRole('heading', { name: 'Fixture user settings' })).toBeVisible();
  await settings.close();
  await logout();
  expect((await login('replacement')).avatar).toBe(identity + '/avatar/replacement.png');
  await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(2);
  await logout();

  const imported = '/api/session/avatar';
  expect((await page.request.get(imported)).status()).toBe(401);
  for (const [variant, width] of [['upload-first', 64], ['upload-replacement', 2]]) {
    expect((await login(variant)).avatar).toBe(imported);
    await expect.poll(() => image.evaluate(img => img.naturalWidth)).toBe(width);
    const response = await page.request.get(imported);
    expect(response.headers()['content-type']).toBe('image/webp');
    expect(response.headers()['cache-control']).toBe('no-store');
    await logout();
  }
  expect((await login('none')).avatar).toBeNull();
  expect((await page.request.get(imported)).status()).toBe(404);
  await logout();

  expect((await login('broken', 'admin')).avatar).toBe(identity + '/avatar/broken.png');
  await expect(fallback).toBeVisible();
  await expect(image).toHaveCount(0);
  await logout();

  const priorRequests = avatarRequests.length;
  for (const variant of ['insecure', 'inline', 'none']) {
    expect((await login(variant)).avatar).toBeNull();
    await expect(fallback).toBeVisible();
    await expect(image).toHaveCount(0);
    await logout();
  }
  expect(avatarRequests).toHaveLength(priorRequests);
});
