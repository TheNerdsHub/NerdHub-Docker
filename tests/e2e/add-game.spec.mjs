import { expect, test } from '@playwright/test';
import { app, coverPng, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('guests see no Add Game controls or requests and sign-in returns to the new game form', async ({ page }) => {
  const requests = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await page.goto('/games');
  await expect(page.locator('.game-card').first()).toBeVisible();
  await expect(page.locator('a[href="/games/add"]')).toHaveCount(0);
  await page.goto('/games/add');
  await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
  await expect(page.getByLabel('Game Title')).toHaveCount(0);
  expect(requests.some(path => path.startsWith('/api/Games/submissions'))).toBe(false);
  await page.locator('main').getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in as member' }).click();
  await expect(page).toHaveURL(app + '/games/add');
  await expect(page.getByRole('checkbox', { name: 'Add me as an owner' })).toBeChecked();
});

for (const width of [320, 1280]) {
  test('a member checks existing entries and chooses ownership at ' + width, async ({ page, browser }) => {
    const admin = await browser.newPage({ baseURL: app, ignoreHTTPSErrors: true });
    await restrictNetwork(admin.context());
    const headers = { 'X-CSRF-TOKEN': await signIn(admin, 'admin') };
    await page.setViewportSize({ width, height: 800 });
    const requests = [];
    page.on('request', request => requests.push(new URL(request.url()).pathname));
    let id;
    try {
      await signIn(page, 'member');
      if (width < 500) {
        await page.getByRole('button', { name: 'Open Navigation' }).click();
        await page.getByRole('button', { name: 'Games Menu' }).click();
        await page.locator('header').getByRole('link', { name: 'Add Game' }).click();
      } else {
        await page.goto('/games');
        await page.locator('main').getByRole('link', { name: 'Add Game' }).click();
      }
      await expect(page).toHaveURL(app + '/games/add');
      const form = page.getByRole('group', { name: 'Game Information' });
      const title = form.getByLabel('Game Title');
      const platform = form.getByLabel('Platform', { exact: true });
      const owner = form.getByRole('checkbox', { name: 'Add me as an owner' });
      const submit = form.getByRole('button', { name: 'Add to Library' });
      const suggestions = form.getByRole('region', { name: 'Did you mean?' });
      await expect(owner).toBeChecked();
      await expect(form).toContainText('fixture-member as a named owner');
      await expect(form).not.toContainText(firstSteamId);
      await expect(form.getByRole('button', { name: 'Add Owner' })).toHaveCount(0);
      await expect(form.getByText('Match an Imported Game')).toHaveCount(0);
      await expect(page.locator('main a[href^="/admin"]')).toHaveCount(0);
      await title.fill('Fixture Al');
      await platform.fill('Arcade');
      const existing = suggestions.getByRole('link', { name: 'Fixture Alpha' });
      await expect(existing).toHaveAttribute('target', '_blank');
      await expect(existing).toHaveAttribute('href', /^\/games\/[a-f0-9]{24}$/);
      await expect(suggestions.getByRole('link', { name: 'Fixture Alpine' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

      const name = 'Member browser submission ' + width;
      await title.fill(name);
      await form.getByLabel('Description').fill('An original arcade game.');
      await form.getByLabel('Cover Image').setInputFiles(coverPng);
      if (width === 320) await owner.uncheck();
      const saved = page.waitForResponse(response =>
        response.request().method() === 'POST' && response.url().endsWith('/api/Games/submissions'));
      await submit.click();
      const response = await saved;
      expect(response.status()).toBe(201);
      id = (await response.json()).id;
      await expect(page.getByRole('link', { name: 'View Game' })).toHaveAttribute('href', '/games/' + id);
      await expect(owner).toBeChecked();
      await expect(title).toHaveValue('');
      const game = await (await page.request.get('/api/Games/by-id/' + id)).json();
      expect(game.ownerCount).toBe(width === 320 ? 0 : 1);
      if (width !== 320) expect(game.manualOwners).toMatchObject([{ name: 'fixture-member' }]);
      await title.fill(name);
      await platform.fill('arcade');
      await expect(suggestions).toContainText('Same title and platform');
      await expect(submit).toBeDisabled();
      const opening = page.context().waitForEvent('page');
      await suggestions.getByRole('link', { name }).click();
      const match = await opening;
      await expect(match.getByRole('heading', { name, exact: true })).toBeVisible();
      await match.close();
      await expect(title).toHaveValue(name);
      expect(requests.filter(path => /\/api\/Games\/(providers|manual|get-all-usernames|metadata)/i.test(path))).toEqual([]);
    } finally {
      if (id) expect((await admin.request.delete('/api/Games/by-id/' + id, { headers })).status()).toBe(204);
      await admin.close();
    }
  });
}

test('members can search provider titles and a known Steam ID stays read-only', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/games/add');
  await page.getByLabel('Add From').selectOption('steam');
  await page.getByLabel('Search Steam by Title').fill('Member Race');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('button', { name: /Member Racer · 780106/ }).click();
  const id = page.getByLabel('Steam App ID');
  await expect(id).toHaveValue('780106');
  await expect(page.getByLabel('Custom Title', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add to Library' })).toBeEnabled();
  await id.fill('200');
  const suggestions = page.getByRole('region', { name: 'Did you mean?' });
  await expect(suggestions).toContainText('Same Steam App ID');
  await expect(suggestions.getByRole('link', { name: 'Fixture Alpha' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add to Library' })).toBeDisabled();
});
