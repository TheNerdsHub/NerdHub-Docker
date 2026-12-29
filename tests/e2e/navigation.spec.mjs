import { expect, test } from '@playwright/test';
import { app, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

for (const [scheme, preference, expected] of [
  ['light', null, true], ['dark', null, false], ['light', 'false', false],
  ['dark', 'true', true], ['light', 'invalid', true], ['light', '"true"', true],
  ['light', 'blocked', true], ['missing', null, false],
]) {
  test(`first paint and theme control agree for ${scheme} and ${preference}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme === 'missing' ? 'light' : scheme });
    await page.addInitScript(({ preference, scheme }) => {
      if (scheme === 'missing') window.matchMedia = undefined;
      if (preference === 'blocked') Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked'); } });
      else if (preference) localStorage.setItem('nerdhub-light', preference);
    }, { preference, scheme });
    let resume;
    const hold = new Promise(resolve => { resume = resolve; });
    await page.route('**/_app/immutable/**/*.js', async route => { await hold; await route.continue(); });
    await page.goto('/', { waitUntil: 'commit' });
    try {
      await expect(page.locator('body')).toBeAttached();
      expect(await page.locator('html').evaluate(root => root.classList.contains('light'))).toBe(expected);
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', expected ? '#f8f6f1' : '#0c1120');
    } finally { resume(); }
    await expect(page.getByRole('button', { name: expected ? 'Use Dark Theme' : 'Use Light Theme' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  });
}

test('system theme changes stop after an explicit choice', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveClass(/light/);
  expect(await page.evaluate(() => localStorage.getItem('nerdhub-light'))).toBeNull();
  await page.getByRole('button', { name: 'Use Dark Theme' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(page.locator('html')).not.toHaveClass(/light/);
});

for (const path of ['/game-night', '/admin?section=games', '/brackets', '/games?q=Alpha#results', '/quotes?q=Seed+quote']) {
  test('OIDC returns to ' + path, async ({ page }) => {
    await page.goto(path);
    const button = page.locator(path.startsWith('/game') && path !== '/game-night' ? 'header' : 'main')
      .getByRole('button', { name: 'Sign In', exact: true });
    await button.click();
    await page.getByRole('button', { name: 'Sign in as member' }).click();
    await expect(page).toHaveURL(app + path);
    if (path.startsWith('/admin')) await expect(page.getByRole('heading', { name: /Administrator Access Required|Access Denied/ })).toBeVisible();
  });
}

test('profile is the only sign-out control and failed logout can be retried', async ({ page }) => {
  await signIn(page, 'admin');
  await expect(page.locator('#site-nav')).not.toContainText('Sign Out');
  await page.route('**/api/profile', route => route.fulfill({ status: 503 }));
  await page.route('**/api/session/logout', route => route.fulfill({ status: 500 }), { times: 1 });
  await page.goto('/profile');
  const logout = page.getByRole('button', { name: 'Sign Out' });
  await expect(logout).toHaveCount(1);
  await logout.click();
  await expect(page.getByRole('alert').filter({ hasText: /logout/ })).toBeVisible();
  await logout.click();
  await expect(page).toHaveURL(app + '/');
});

test('Back and Cancel restore the bracket creation trigger on mobile', async ({ page }) => {
  await signIn(page, 'admin');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/brackets');
  for (const name of ['New Bracket', 'New Template', /College Basketball.*Use Template/]) {
    const trigger = page.getByRole('button', { name }).first();
    await trigger.focus();
    const y = await page.evaluate(() => scrollY);
    await trigger.press('Enter');
    const back = page.getByRole('button', { name: '← Back to Brackets' });
    await expect(back).toBeFocused();
    await page.getByRole('textbox', { name: /Bracket Name|Template Name/ }).fill('unfinished');
    await back.press('Space');
    await expect(trigger).toBeFocused();
    expect(await page.evaluate(() => scrollY)).toBe(y);
    await trigger.click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(trigger).toBeFocused();
  }
});
