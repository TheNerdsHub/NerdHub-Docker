import { test, expect } from '@playwright/test';
import { app, appVersion, firstSteamId, production, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('browse, page, search, and return to the same library results', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Featured Games' })).toBeVisible();
  await expect(page.locator('main a[href^="/games/"]')).toHaveCount(4);
  await page.getByRole('link', { name: 'Browse Games' }).click();
  await expect(page.getByRole('button', { name: 'Next' })).toBeEnabled();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(`${app}/games?page=2`);
  await expect(page.getByText('Page 2 of 2', { exact: true })).toBeVisible();

  const search = page.getByPlaceholder('Search games...').filter({ visible: true });
  await search.fill('Fixture Alpha');
  await expect(page).toHaveURL(url => url.pathname === '/games' && !url.searchParams.has('page'));
  const game = page.locator('main a[href="/games/200"]');
  await expect(game).toBeVisible();
  await expect(page.locator('main a[href^="/games/"]')).toHaveCount(1);
  await game.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Fixture Alpha' })).toBeVisible();
  await expect(page.getByText('Playtime Statistics')).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue('Fixture Alpha');
  await expect(game).toBeVisible();
  expect(pageErrors).toEqual([]);

  await page.goto('/about');
  const appRelease = page.getByRole('heading', { name: 'NerdHub App' }).locator('..');
  const discordRelease = page.getByRole('heading', { name: 'Discord Bot' }).locator('..');
  await expect(appRelease.getByText(appVersion, { exact: true })).toHaveCount(2);
  await expect(appRelease.getByText('Up to date')).toBeVisible();
  await expect(discordRelease.getByText('v2024.01.01.000000')).toBeVisible();
  await expect(discordRelease.getByText('v2024.02.01.000000')).toBeVisible();
  await expect(discordRelease.getByText('Update available')).toBeVisible();
  await page.goto('/a-page-that-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('without OIDC the admin console and quote archive work without sign-in', async ({ page }) => {
  // The production fixture is API-only. Serve the same web build against its open API.
  await page.route('**/api/**', async route => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({ url: production + pathname + search });
    await route.fulfill({ response });
  });
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign in|Sign out/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Profile' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Quotes' }).click();
  await expect(page.getByTitle('Delete quote').first()).toBeVisible();
});

test('real member sign-in unlocks quotes and profile and keeps the admin route restricted', async ({ page }) => {
  await page.goto('/quotes');
  await expect(page.getByRole('heading', { name: 'Sign in to continue' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Fixture sign-in' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in as member' }).click();
  await expect(page).toHaveURL(`${app}/`);

  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'Agent Profile' })).toBeVisible();
  await expect(page.getByText('member@example.test')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Timeline' })).toHaveCount(0);
  await page.goto('/timeline');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await page.goto('/quotes');
  await expect(page.getByPlaceholder('Search quotes...').filter({ visible: true })).toBeVisible();
  await expect(page.getByTitle('Delete quote')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.getByRole('table').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Kanban' }).click();
  await expect(page.getByRole('tabpanel')).toBeVisible();

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Administrator access required' })).toBeVisible();
});

test('admin signs in, deletes a quote, and can follow a pricing update', async ({ page }) => {
  const csrfToken = await signIn(page, 'admin');
  const quoteText = 'Browser-only quote for deletion';
  const created = await page.request.post('/api/Quotes', {
    headers: { 'X-CSRF-TOKEN': csrfToken },
    data: { quoteText, submitter: 'Browser fixture', quotedPersons: ['Browser author'] },
  });
  expect(created.status()).toBe(201);

  await page.goto('/quotes');
  await page.getByPlaceholder('Search quotes...').filter({ visible: true }).fill(quoteText);
  const quote = page.getByText(`"${quoteText}"`, { exact: true });
  await expect(quote).toBeVisible();
  const removeQuote = page.getByRole('button', { name: 'Delete quote' });
  await expect(removeQuote).toHaveCount(1);
  const { id } = await created.json();
  const deletion = page.waitForResponse(response =>
    response.request().method() === 'DELETE' && new URL(response.url()).pathname === `/api/Quotes/${id}`);
  page.once('dialog', dialog => dialog.accept());
  await removeQuote.click();
  expect((await deletion).status()).toBe(204);
  await expect(quote).toHaveCount(0);

  await page.goto('/admin');
  if ((await page.request.get('/api/Games/206')).status() === 404) {
    const sync = await page.request.post('/api/Games/update-owned-games?appIdsToUpdate=206', {
      headers: { 'X-CSRF-TOKEN': csrfToken, 'Content-Type': 'application/json' },
      data: JSON.stringify(firstSteamId),
    });
    expect(sync.ok()).toBe(true);
  }
  const pricing = page.getByRole('button', { name: 'Update game prices' });
  await expect(pricing).toBeEnabled();
  await pricing.click();
  await expect(page.getByText('Partial', { exact: true })).toBeVisible({ timeout: 32_000 });
  await page.getByRole('button', { name: 'Review Steam lookup failures (1)' }).click();
  await expect(page.getByRole('checkbox', { name: '206', exact: true })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: '204', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add 0 to blacklist' })).toBeDisabled();
  await page.getByText('Full results').click();
  await expect(page.getByText(/"unavailableGamesCount": 1/)).toBeVisible();
});
