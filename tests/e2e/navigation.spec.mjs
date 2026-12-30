import { expect, test } from '@playwright/test';
import { app, production, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

for (const [scheme, preference, expected] of [
  ['light', null, true], ['dark', null, false], ['light', 'false', false],
  ['dark', 'true', true], ['light', 'invalid', true], ['light', '"true"', true],
  ['light', 'blocked', true], ['missing', null, false],
]) {
  test(`visitor theme before and after loading for ${scheme} and ${preference}`, async ({ page }) => {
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
    await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Use (Dark|Light) Theme/ })).toHaveCount(0);
    expect(await page.locator('html').evaluate(root => root.classList.contains('light'))).toBe(expected);
  });
}

test('without OIDC the navbar switch and Use System button control the theme', async ({ page }) => {
  await page.route('**/api/session', async route => {
    const response = await route.fetch({ url: production + '/api/session' });
    await route.fulfill({ response });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.locator('#site-nav').getByRole('button', { name: 'Use Light Theme' })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveClass(/light/);
  expect(await page.evaluate(() => localStorage.getItem('nerdhub-light'))).toBeNull();
  await page.getByRole('button', { name: 'Use Dark Theme' }).click();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(page.locator('html')).not.toHaveClass(/light/);
  await page.getByRole('button', { name: 'Use System' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Use Dark Theme' })).toBeFocused();
  await expect(page.locator('html')).toHaveClass(/light/);
  expect(await page.evaluate(() => localStorage.getItem('nerdhub-light'))).toBeNull();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).not.toHaveClass(/light/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0c1120');
  await expect(page.getByRole('button', { name: 'Use System' })).toHaveCount(0);
});

test('profile theme controls follow the device or an explicit choice and optionally appear in navigation', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, 'member');
  const nav = page.locator('#site-nav');
  const navbarSwitch = nav.getByRole('button', { name: /Use (Dark|Light) Theme/ });
  const profileSwitch = page.locator('main').getByRole('button', { name: /Use (Dark|Light) Theme/ });
  const system = page.getByRole('checkbox', { name: 'Use System' });
  const show = page.getByRole('checkbox', { name: 'Show Theme Switch in Navigation' });
  await expect(navbarSwitch).toHaveCount(0);
  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'User Preferences' })).toBeVisible();
  await expect(system).toBeChecked();
  await expect(show).toBeEnabled();
  await expect(show).not.toBeChecked();
  await expect(profileSwitch).toHaveAccessibleName('Use Light Theme');
  await page.getByRole('region', { name: 'User Preferences' }).screenshot({ path: '/artifacts/user-preferences.png' });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(profileSwitch).toHaveAccessibleName('Use Dark Theme');
  await system.press('Space');
  await expect(system).not.toBeChecked();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/light/);
  await show.check();
  await expect(navbarSwitch).toHaveAccessibleName('Use Dark Theme');
  await page.reload();
  await expect(show).toBeChecked();
  await expect(system).not.toBeChecked();
  await expect(navbarSwitch).toHaveAccessibleName('Use Dark Theme');
  await expect(page.getByRole('button', { name: 'Use System' })).toHaveCount(0);
  await navbarSwitch.press('Space');
  await expect(profileSwitch).toHaveAccessibleName('Use Light Theme');
  await system.check();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(navbarSwitch).toHaveAccessibleName('Use Dark Theme');
  expect(await page.evaluate(() => localStorage.getItem('nerdhub-light'))).toBeNull();
  await profileSwitch.click();
  await expect(system).not.toBeChecked();
  await expect(navbarSwitch).toHaveAccessibleName('Use Light Theme');
  await nav.getByRole('link', { name: 'Quotes' }).click();
  await expect(page).toHaveURL(/\/quotes$/);
  await expect(navbarSwitch).toBeVisible();
  await page.goBack();
  await expect(show).toBeChecked();
  await show.uncheck();
  await expect(navbarSwitch).toHaveCount(0);
  await show.check();
  await page.getByRole('button', { name: 'Sign Out' }).click();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await expect(navbarSwitch).toHaveCount(0);
  await signIn(page, 'admin');
  await page.goto('/profile');
  await expect(show).toBeEnabled();
  await expect(show).not.toBeChecked();
  await expect(navbarSwitch).toHaveCount(0);
});

for (const path of ['/game-night', '/admin?section=games', '/brackets', '/games?q=Alpha#results', '/games/200#achievements', '/quotes?q=Seed+quote']) {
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

test('a member opening a shared bracket returns to its board after signing in', async ({ page, browser }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const created = await page.request.post('/api/brackets', {
    headers, data: { size: 2, name: 'Shared playoff', teams: ['Left', 'Right'], rounds: ['Final'] },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const path = '/brackets/' + id + '#content';
  const visitor = await browser.newPage({ ignoreHTTPSErrors: true });
  try {
    await restrictNetwork(visitor.context());
    await visitor.goto(app + path);
    await visitor.locator('main').getByRole('button', { name: 'Sign In', exact: true }).click();
    await visitor.getByRole('button', { name: 'Sign in as member' }).click();
    await expect(visitor).toHaveURL(app + path);
    await expect(visitor.getByRole('heading', { name: 'Shared playoff' })).toBeVisible();
  } finally {
    await visitor.close();
    await expect(await page.request.delete('/api/brackets/' + id, { headers })).toBeOK();
  }
});

for (const path of ['/games/0', '/brackets/not-an-id']) {
  test('invalid sign-in destination returns home for ' + path, async ({ page }) => {
    await page.goto('/api/session/login?returnUrl=' + encodeURIComponent(path));
    await page.getByRole('button', { name: 'Sign in as member' }).click();
    await expect(page).toHaveURL(app + '/');
  });
}

test('canceling sign-in keeps the shared quote and retry opens only that quote', async ({ page, browser }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?q=Seed+quote');
  const link = await page.getByRole('link', { name: 'Permalink' }).first().getAttribute('href');
  const path = link + '#content';
  const visitor = await browser.newPage({ ignoreHTTPSErrors: true });
  try {
    await restrictNetwork(visitor.context());
    await visitor.goto(app + path);
    const signInPrompt = visitor.locator('main').getByRole('button', { name: 'Sign In', exact: true });
    await signInPrompt.click();
    await visitor.getByRole('button', { name: 'Cancel Sign-in' }).click();
    await expect(visitor).toHaveURL(app + path);
    await expect(signInPrompt).toBeVisible();
    await expect(visitor.getByText(/Seed quote/)).toHaveCount(0);
    await signInPrompt.click();
    await visitor.getByRole('button', { name: 'Sign in as member' }).click();
    await expect(visitor).toHaveURL(app + path);
    await expect(visitor.getByRole('link', { name: 'Permalink' })).toHaveCount(1);
    await expect(visitor.getByRole('link', { name: 'Permalink' })).toHaveAttribute('href', link);
    await expect(visitor.getByText(/Seed quote/).first()).toBeVisible();
  } finally { await visitor.close(); }
});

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

test('View Library underlines on hover and keyboard focus in either theme without shifting', async ({ page }) => {
  await signIn(page, 'admin');
  const link = page.getByRole('link', { name: 'View Library →' });
  const underline = () => link.evaluate(el => {
    const style = getComputedStyle(el, '::after');
    return { scale: new DOMMatrix(style.transform).a, duration: style.transitionDuration };
  });
  for (const [index, section] of ['games', 'accounts', 'imports', 'platforms', 'maintenance', 'schedules', 'about'].entries()) {
    const reduced = index >= 2;
    await page.emulateMedia({ colorScheme: index % 2 ? 'light' : 'dark', reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await page.mouse.move(0, 0);
    await page.goto('/admin?section=' + section);
    await expect(link).toHaveAttribute('href', '/games');
    await expect.poll(underline).toEqual({ scale: 0, duration: reduced ? '0s' : '0.3s' });
    const original = await link.boundingBox();
    await link.hover();
    await expect.poll(underline).toMatchObject({ scale: 1 });
    expect(await link.boundingBox()).toEqual(original);
    await page.mouse.move(0, 0);
    await expect.poll(underline).toMatchObject({ scale: 0 });
    const firstSection = page.getByRole('navigation', { name: 'Admin Sections' }).getByRole('link').first();
    await firstSection.press('Shift+Tab');
    await expect(link).toBeFocused();
    await expect.poll(underline).toMatchObject({ scale: 1 });
    expect(await link.boundingBox()).toEqual(original);
  }
});

test('View Library works on the first tap on a phone', async ({ browser }) => {
  const page = await browser.newPage({ baseURL: app, viewport: { width: 375, height: 667 }, hasTouch: true, ignoreHTTPSErrors: true });
  try {
    await restrictNetwork(page.context());
    await signIn(page, 'admin');
    await page.goto(app + '/admin?section=about');
    await page.getByRole('link', { name: 'View Library →' }).tap();
    await expect(page).toHaveURL(app + '/games');
    await expect(page.getByRole('heading', { name: 'Game Library' })).toBeVisible();
  } finally { await page.close(); }
});
