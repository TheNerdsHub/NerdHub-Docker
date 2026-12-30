import { expect, test } from '@playwright/test';
import { firstSteamId, secondSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('library defaults, filtered totals and cold pagination retain the correct archive size', async ({ page }) => {
  const catalog = await (await page.request.get('/api/catalog?hideNoPrice=true')).json();
  const all = await (await page.request.get('/api/catalog?hideNoPrice=false')).json();
  await page.goto('/games');
  const count = page.locator('.library-heading [role=status]');
  await expect(count).toHaveText(`${catalog.total}/${all.total} Games`);
  await expect(page.getByLabel('Sort By')).toHaveValue('owners');
  await expect(page.getByRole('button', { name: /Descending/ })).toBeVisible();
  await page.getByRole('button', { name: 'Hiding Unpriced Steam Games', exact: true }).click();
  await expect(count).toHaveText(`${all.total}/${all.total} Games`);
  await expect(page).toHaveURL(/hideNoPrice=false/);
  await page.goto('/games');
  await expect(page.getByRole('button', { name: 'Hide Unpriced Steam Games', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.goto('/games?page=2');
  await expect(count).toHaveText(`${catalog.total}/${all.total} Games`);
  await page.goto('/games?q=NothingLikeThisExistsInTheCatalog');
  await expect(count).toHaveText(`0/${all.total} Games`);

  await signIn(page, 'member');
  const quotes = await (await page.request.get('/api/Quotes/page')).json();
  await page.goto('/quotes?page=2');
  await expect(count).toHaveText(`${quotes.total}/${quotes.total} Quotes`);
  await page.getByRole('searchbox').fill('Seed quote 00');
  await expect(count).toHaveText(`1/${quotes.total} Quotes`);
  await page.getByRole('searchbox').fill('NoQuotesMatchThisParticularText');
  await expect(count).toHaveText(`0/${quotes.total} Quotes`);
});

test('dropdowns support keyboard, direct links, member access and mobile navigation', async ({ page }) => {
  await signIn(page, 'member');
  const nav = page.getByRole('navigation', { name: 'Main Navigation' });
  await expect(nav.getByRole('link')).toHaveText(['Games', 'Quotes', 'Profile']);
  await expect(nav.getByRole('button', { name: 'Profile Menu' })).toHaveCount(0);
  const games = nav.getByRole('button', { name: 'Games Menu' });
  await games.press('ArrowDown');
  await expect(nav.getByRole('link')).toHaveText(['Games', 'Schedule Game Night', 'Wishlists', 'Brackets', 'Add Game', 'Quotes', 'Profile']);
  await expect(nav.getByRole('link', { name: 'Schedule Game Night' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(games).toBeFocused();
  await expect(games).toHaveAttribute('aria-expanded', 'false');
  await nav.getByRole('link', { name: 'Games', exact: true }).hover();
  await expect(nav.getByRole('link', { name: 'Wishlists' })).toBeVisible();
  await nav.getByRole('link', { name: 'Games', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Game Library' })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole('button', { name: 'Open Navigation' }).click();
  await games.click();
  await nav.getByRole('link', { name: 'Schedule Game Night' }).click();
  await expect(page).toHaveURL(/\/game-night$/);
  await expect(nav).toBeHidden();
  await page.goto('/games/200');
  await expect(page.getByRole('region', { name: 'Party Play' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Party Play' })).toHaveCount(0);
});

test('the theme switch and scrollbars follow the saved theme and motion preference', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await signIn(page, 'member');
  await page.goto('/profile');
  await page.getByRole('checkbox', { name: 'Show Theme Switch in Navigation' }).check();
  await page.goto('/games');
  const theme = page.getByRole('button', { name: /Use (Dark|Light) Theme/ });
  const orb = theme.locator('.orb');
  const thumb = async () => {
    // Keep the pointer off the scrollbar so comparisons use its resting color.
    await page.getByRole('heading', { name: 'Game Library' }).hover();
    return page.locator('html').evaluate(el => CSS.supports('selector(::-webkit-scrollbar)')
      ? getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor
      : getComputedStyle(el).scrollbarColor);
  };
  await expect(orb).toHaveCSS('transition-duration', /0\.45s/);
  const darkThumb = await thumb();
  expect(darkThumb).toBeTruthy();
  expect(darkThumb).not.toBe('auto');
  expect(darkThumb).not.toBe('rgba(0, 0, 0, 0)');
  await theme.click();
  await expect(theme).toHaveAccessibleName('Use Dark Theme');
  await expect(orb).toHaveCSS('background-color', 'rgb(255, 207, 54)');
  expect(await thumb()).not.toBe(darkThumb);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(theme).toHaveAccessibleName('Use Dark Theme');
  await expect(orb).toHaveCSS('transition-duration', '0s');
  await theme.press('Space');
  await expect(theme).toHaveAccessibleName('Use Light Theme');
  expect(await thumb()).toBe(darkThumb);
});

test('the Steam scan stays out of the ignore list and the accounts controls align', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?tool=matches');
  const scan = page.getByRole('button', { name: 'Scan for Steam Matches' });
  await page.getByRole('button', { name: 'Review Steam Matches' }).click();
  await expect(scan).toBeVisible();
  await page.getByRole('button', { name: 'Steam Ignore List' }).click();
  await expect(page.getByLabel('Sort Ignored Games')).toBeVisible();
  await expect(scan).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  const select = page.getByRole('columnheader', { name: 'Select' });
  await expect(select).toHaveCSS('white-space', 'nowrap');
  await expect(page.getByRole('columnheader', { name: 'Actions' })).toHaveCSS('text-align', 'end');
  await expect(page.locator('.accounts td .actions').first()).toHaveCSS('justify-content', 'end');
});

test('a reviewed game can be edited from details or the queue and free access stays scoped to its store', async ({ page }) => {
  page.setDefaultTimeout(8000);
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const name = 'Free Mobile Party Fixture';
  const created = await page.request.post('/api/Games/manual', { headers, multipart: { Name: name, Platform: 'Windows' } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const read = async () => (await page.request.get('/api/Games/by-id/' + id)).json();
  const plan = async (store, systems = []) => {
    const result = await page.request.post('/api/party/plan', {
      headers, data: { players: [firstSteamId, secondSteamId], size: 2, maxBuyers: 0, mods: 'include', store, systems },
    });
    await expect(result).toBeOK();
    return (await result.json()).items.find(game => game.id === id);
  };
  try {
    await page.goto('/games/' + id);
    const section = page.getByRole('region', { name: 'Party Play' });
    const edit = section.getByRole('button', { name: 'Edit Party Play' });
    const save = section.getByRole('button', { name: 'Save Party Settings' });
    await edit.click();
    await section.getByLabel('Compatible Stores').fill('steam, ps, PlayStation, Google Play Store');
    await section.getByRole('button', { name: 'Add Free Version' }).click();
    await section.getByLabel('Free Store or Platform').fill('google play');
    await section.getByRole('combobox', { name: 'Access', exact: true }).selectOption({ label: 'Free with Ads' });
    await section.getByLabel('Ad-Free Price').fill('1.99 USD');
    await page.setViewportSize({ width: 320, height: 650 });
    await expect(section.getByLabel('Ad-Free Price')).toHaveValue('1.99 USD');
    expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await save.click();
    await expect(section).toContainText('Crossplay · Steam / PlayStation / Google Play');
    await expect(section).toContainText('Free with ads');
    await expect(section).toContainText('Ad-free option 1.99 USD');
    const snapshot = await read();
    expect(snapshot.partyPlay.stores).toEqual(['Steam', 'PlayStation', 'Google Play']);
    expect(snapshot.partyPlay.freeVersions[0]).toMatchObject({ store: 'Google Play', withAds: true, adFreePrice: '1.99 USD' });
    expect(await plan('Google Play Store')).toMatchObject({
      free: true, reason: 'Free with ads on Google Play · Ad-free option 1.99 USD', buyersNeeded: 0,
    });
    expect(await plan('Steam')).toBeUndefined();
    expect(await plan('PS')).toBeUndefined();
    expect(await plan('', ['Windows'])).toBeUndefined();

    await page.goto('/games?q=' + encodeURIComponent(name));
    await expect(page.locator('.game-card').filter({ hasText: name })).toContainText('Free with ads on Google Play');
    await page.goto('/admin?tool=party');
    await page.getByRole('button', { name: 'Reviewed Games' }).click();
    await page.getByLabel('Search Party Games').fill(name);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const row = page.getByRole('article').filter({ hasText: name });
    await row.getByRole('button', { name: 'Edit Party Play' }).click();
    await expect(row.getByLabel('Ad-Free Price')).toHaveValue('1.99 USD');
    await row.getByLabel('Maximum Players').fill('9');
    await row.getByRole('button', { name: 'Save Party Settings' }).click();
    await expect(page.getByText(/Party settings saved/)).toBeVisible();
    await row.getByRole('link', { name }).click();
    await expect(section).toContainText('2–9 players');
    await edit.click();
    await section.getByLabel('Maximum Players').fill('8');
    const current = await read();
    const replaced = await page.request.post('/api/Games/by-id/' + id + '/party-play', {
      headers, data: { expectedRevision: current.editRevision, expectedRootId: id, partyPlay: { ...current.partyPlay, maxPlayers: 10 } },
    });
    await expect(replaced).toBeOK();
    await save.click();
    await expect(section.getByRole('alert')).toBeVisible();
    await expect(section.getByLabel('Maximum Players')).toHaveValue('8');
    await section.getByRole('button', { name: 'Discard Changes and Reload' }).click();
    await expect(section).toContainText('2–10 players');
    await edit.click();
    await section.getByRole('button', { name: 'Mark Unreviewed' }).click();
    await expect(section).toContainText('hasn’t been reviewed');
    expect(await plan('Google Play')).toBeUndefined();
  } finally {
    await expect(await page.request.delete('/api/Games/by-id/' + id, { headers })).toBeOK();
  }
});
