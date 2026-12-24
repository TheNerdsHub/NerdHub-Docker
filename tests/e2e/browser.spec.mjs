import { test, expect } from '@playwright/test';
import { app, appVersion, firstSteamId, production, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('browse, scroll, search, and return to the same library results', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Featured Games' })).toBeVisible();
  await expect(page.locator('main a[href^="/games/"]')).toHaveCount(4);
  await page.getByRole('link', { name: 'Browse Games' }).click();
  const cards = page.locator('.games-grid .game-card');
  await expect(cards).toHaveCount(48);
  const first = await cards.first().innerText();
  await page.getByRole('button', { name: 'Load more' }).scrollIntoViewIfNeeded();
  await expect(cards.nth(48)).toBeVisible();
  expect(await cards.first().innerText()).toEqual(first);
  await expect(page).toHaveURL(app + '/games');
  const lastGame = cards.last().getByRole('link');
  await lastGame.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => window.scrollY);
  await lastGame.click();
  await expect(page).toHaveURL(/\/games\/[a-f0-9]+$/);
  await page.goBack();
  await expect(cards.nth(48)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(position, -1);
  await expect(lastGame).toBeInViewport();

  const search = page.getByPlaceholder('Search Games...').filter({ visible: true });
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
  await expect(page).toHaveURL(app + '/admin?section=about');
  await expect(page.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible();
  await signIn(page, 'admin');
  await page.getByRole('button', { name: 'Profile Menu' }).click();
  await page.getByRole('link', { name: 'Admin', exact: true }).click();
  await page.getByRole('link', { name: 'About', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'System Info' })).toBeVisible();
  const appRelease = page.getByRole('region', { name: 'NerdHub App' });
  const discordRelease = page.getByRole('region', { name: 'Discord Bot' });
  await expect(appRelease.getByText(appVersion, { exact: true })).toHaveCount(2);
  await expect(appRelease.locator('.current').filter({ hasText: 'Up to Date' })).toBeVisible();
  await expect(discordRelease.getByText('v2024.01.01.000000')).toBeVisible();
  await expect(discordRelease.getByText('v2024.02.01.000000')).toBeVisible();
  await expect(discordRelease.locator('.update').filter({ hasText: 'Update Available' })).toBeVisible();
  await page.goto('/a-page-that-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page Not Found' })).toBeVisible();
});

test('without OIDC the admin console, quote archive and bracket deletion work without sign-in', async ({ page }) => {
  // The production fixture is API-only. Serve the same web build against its open API.
  await page.route('**/api/**', async route => {
    const { pathname, search } = new URL(route.request().url());
    const response = await route.fetch({ url: production + pathname + search });
    await route.fulfill({ response });
  });
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Admin Dashboard' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign In|Sign Out/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Profile' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Quotes' }).click();
  await expect(page.getByTitle('Delete Quote')).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit Quotes' }).click();
  await expect(page.getByTitle('Delete Quote').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTitle('Delete Quote')).toHaveCount(0);
  await page.getByRole('link', { name: 'Archived Quotes' }).click();
  await expect(page.getByText(/Sign-in is off.*Everyone with access/)).toBeVisible();
  await page.getByRole('button', { name: 'Games Menu' }).click();
  await page.getByRole('link', { name: 'Brackets', exact: true }).click();
  await page.getByRole('button', { name: 'New Template' }).click();
  await page.getByLabel('Template Name').fill('Open Draw');
  await page.getByRole('button', { name: 'Save Template' }).click();
  const remove = page.getByRole('button', { name: 'Delete Template Open Draw' });
  await expect(remove).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await expect(remove).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Reusable Templates' })).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test('real member sign-in unlocks quotes and profile and keeps the admin route restricted', async ({ page }) => {
  await page.goto('/quotes');
  await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign In', exact: true }).last().click();
  await expect(page.getByRole('heading', { name: 'Fixture sign-in' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign in as member' }).click();
  await expect(page).toHaveURL(`${app}/`);

  await page.goto('/profile');
  await expect(page.getByRole('heading', { name: 'My Profile' })).toBeVisible();
  await expect(page.getByText('member@example.test')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Linked Accounts' })).toBeVisible();
  await expect(page.locator('a[href="https://steamcommunity.com/profiles/76561198000000001"]')).toBeVisible();
  const edit = page.getByRole('button', { name: 'Edit Profile' });
  await edit.click();
  const steam = page.getByRole('group', { name: 'Steam' });
  await page.getByLabel('Display Name').fill('The New Name');
  await steam.getByLabel('Profile URL').fill('javascript:invalid');
  await expect(page.getByText(/Enter a full http/)).toBeVisible();
  await steam.getByLabel('Profile URL').fill('https://example.org/steam');
  await steam.getByLabel('Username').fill('Handle only');
  await page.route('**/api/profile', route => route.fulfill({ status: 503, json: { message: 'Profile temporarily offline' } }), { times: 1 });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Profile temporarily offline');
  await expect(page.getByLabel('Display Name')).toHaveValue('The New Name');
  await save.click();
  await expect(page.getByRole('status')).toHaveText('Profile saved.');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'The New Name' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Open Steam Profile/ })).toHaveAttribute('href', 'https://example.org/steam');
  await edit.click();
  await steam.getByLabel('Profile URL').clear();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await edit.click();
  await expect(steam.getByLabel('Profile URL')).toHaveValue('https://example.org/steam');
  await steam.getByLabel('Profile URL').clear();
  await save.click();
  await expect(page.getByText('Handle only')).toBeVisible();
  await expect(page.getByRole('link', { name: /Open Steam Profile/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Timeline' })).toHaveCount(0);
  await page.goto('/timeline');
  await expect(page.getByRole('heading', { name: 'Page Not Found' })).toBeVisible();
  await page.goto('/quotes');
  await expect(page.getByRole('button', { name: 'Edit Quotes' })).toHaveCount(0);
  await expect(page.getByPlaceholder('Search Quotes...').filter({ visible: true })).toBeVisible();
  await expect(page.getByTitle('Delete Quote')).toHaveCount(0);
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.getByRole('table').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Kanban' }).click();
  await expect(page.getByRole('tabpanel')).toBeVisible();

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible();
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
  await page.getByPlaceholder('Search Quotes...').filter({ visible: true }).fill(quoteText);
  const quote = page.getByText(`"${quoteText}"`, { exact: true });
  await expect(quote).toBeVisible();
  const removeQuote = page.getByRole('button', { name: 'Delete Quote' });
  await expect(removeQuote).toHaveCount(0);
  for (const name of ['Table', 'Kanban', 'Grid']) {
    await page.getByRole('tab', { name }).click();
    await expect(removeQuote).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit Quotes' }).click();
    await expect(removeQuote).toHaveCount(1);
    if (name !== 'Grid') await page.getByRole('button', { name: 'Done Editing' }).click();
  }
  const { id } = await created.json();
  const deletion = page.waitForResponse(response =>
    response.request().method() === 'DELETE' && new URL(response.url()).pathname === `/api/Quotes/${id}`);
  page.once('dialog', dialog => dialog.accept());
  await removeQuote.click();
  expect((await deletion).status()).toBe(204);
  await expect(quote).toHaveCount(0);

  await page.goto('/admin?section=maintenance');
  if ((await page.request.get('/api/Games/206')).status() === 404) {
    const sync = await page.request.post('/api/Games/update-owned-games?appIdsToUpdate=206', {
      headers: { 'X-CSRF-TOKEN': csrfToken, 'Content-Type': 'application/json' },
      data: JSON.stringify(firstSteamId),
    });
    expect(sync.ok()).toBe(true);
  }
  const pricing = page.getByRole('button', { name: 'Update Game Prices' });
  await expect(pricing).toBeEnabled();
  await pricing.click();
  await expect(page.getByText('Partial', { exact: true })).toBeVisible({ timeout: 32_000 });
  await page.getByRole('button', { name: 'Review Steam Lookup Failures (1)' }).click();
  await expect(page.getByRole('checkbox', { name: '206', exact: true })).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: '204', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add 0 to Blacklist' })).toBeDisabled();
  await page.getByText('Full Results').click();
  await expect(page.getByText(/"unavailableGamesCount": 1/)).toBeVisible();
});
