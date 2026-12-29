import { test, expect } from '@playwright/test';
import { restrictNetwork, secondDiscordId, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('Home refreshes the daily quote at server midnight UTC only while a member is viewing it', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-23T12:00:00Z') });
  let reads = 0;
  await page.route('**/api/Quotes/daily', route => route.fulfill({
    headers: { date: ++reads === 1 ? 'Wed, 03 Apr 2024 23:59:30 GMT' : 'Thu, 04 Apr 2024 00:00:01 GMT' },
    json: { quoteText: 'Daily pick ' + reads, quotedPersons: ['Sam'], submitter: 'Logger', timestamp: '2024-02-01T00:00:00Z' },
  }));
  const daily = page.locator('.daily');
  await page.goto('/');
  await expect(daily.getByRole('button', { name: 'Sign In to See the Quote' })).toBeVisible();
  expect(reads).toBe(0);
  await signIn(page, 'member');
  await expect(daily.locator('blockquote')).toHaveText('"Daily pick 1"');
  await page.clock.fastForward(20_000);
  await expect(daily.locator('blockquote')).toHaveText('"Daily pick 1"');
  await page.clock.fastForward(11_000);
  await expect(daily.locator('blockquote')).toHaveText('"Daily pick 2"');
  await page.getByRole('link', { name: 'Browse Games', exact: true }).click();
  await expect(page).toHaveURL(/\/games$/);
  await expect(daily).toHaveCount(0);
  await page.clock.fastForward(86_400_000);
  await expect(page.locator('#site-nav a[href="/profile"]')).toBeAttached();
  expect(reads).toBe(2);
});

test('the daily quote keeps the dialogue and logger when its last attribution is removed', async ({ page }) => {
  const quoteText = 'Alex: "Did we save?"\nJo: "We did."';
  await page.route('**/api/Quotes/daily', route => route.fulfill({ json: {
    id: '000000000000000000000014', quoteText, quotedPersons: [],
    submitter: 'Fixture logger', timestamp: '2024-02-01T00:00:00Z',
  } }));
  await signIn(page, 'member');
  const daily = page.locator('.daily');
  await expect(daily.locator('blockquote')).toHaveText(quoteText);
  await expect(daily.getByText('— Unknown', { exact: true })).toBeVisible();
  await expect(daily.getByText('Logged By: Fixture logger', { exact: true })).toBeVisible();
});

test('a member can collapse and expand an individual quotee across views', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?q=Seed+quote');
  const alice = page.getByRole('button', { name: 'Alice', exact: true });
  const cards = page.locator('.quote-group').filter({ has: alice }).locator('article');
  await expect(cards.first()).toBeVisible();
  await alice.click();
  await expect(alice).toHaveAttribute('aria-expanded', 'false');
  await expect(cards).toHaveCount(0);
  await expect(page.getByText('26 Quotes').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.getByRole('tabpanel', { name: 'Table' })).toBeVisible();
  await expect(alice).toHaveAttribute('aria-expanded', 'false');
  await alice.press('Enter');
  await expect(alice).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.quote-group').filter({ has: alice }).getByRole('table')).toBeVisible();
});

for (const archived of [false, true]) {
  test(`group controls work independently of sorting in ${archived ? 'Archived Quotes' : 'the library'}`, async ({ page }) => {
    const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
    const ids = [];
    try {
      for (const name of ['Alex', 'Jo']) {
        const saved = await page.request.post('/api/Quotes', { headers, data: {
          quoteText: 'Group controls fixture ' + name, quotedPersons: [name], channelName: name, submitter: name,
        } });
        await expect(saved).toBeOK();
        ids.push((await saved.json()).id);
      }
      if (archived) await expect(await page.request.put('/api/Quotes/archive', {
        headers, data: { ids, archived },
      })).toBeOK();
      await page.goto('/quotes?q=Group+controls+fixture' + (archived ? '&archived=true' : ''));
      const panel = page.getByRole('tabpanel');
      const alex = panel.getByRole('button', { name: 'Alex', exact: true });
      const jo = panel.getByRole('button', { name: 'Jo', exact: true });
      const group = name => page.getByRole('group', { name: 'Group Quotes' }).getByRole('button', { name });
      const sort = name => page.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name });
      await page.getByRole('button', { name: 'Edit Quotes' }).click();

      for (const [index, grouping] of ['Person', 'Submitter', 'Channel'].entries()) {
        await page.getByRole('tab', { name: ['Grid', 'Table', 'Kanban'][index] }).click();
        await group(grouping).click();
        await expect(alex).toHaveAttribute('aria-expanded', 'true');
        await expect(panel.getByRole('button', { name: 'Select All By Alex' })).toHaveCount(index ? 0 : 1);
        await alex.click();
        for (const sorting of ['Submitter', 'Person', 'Time']) {
          for (const descending of [true, false]) {
            await sort(sorting).click();
            await expect(sort(sorting)).toContainText(descending ? '↓' : '↑');
            await expect(alex).toHaveAttribute('aria-expanded', 'false');
            await expect(jo).toHaveAttribute('aria-expanded', 'true');
            await expect(panel.getByText('1 Quote', { exact: true })).toHaveCount(2);
            await expect(panel.getByRole('link', { name: 'Permalink' })).toHaveCount(1);
            await alex.press('Enter');
            await expect(alex).toHaveAttribute('aria-expanded', 'true');
            await expect(panel.getByRole('link', { name: 'Permalink' })).toHaveCount(2);
            await alex.press('Space');
            await expect(alex).toHaveAttribute('aria-expanded', 'false');
          }
        }
      }
      await alex.click();
      await sort('Number of Quotes').click();
      await expect(group('Person')).toHaveAttribute('aria-pressed', 'true');
      await expect(alex).toHaveAttribute('aria-expanded', 'false');
      await sort('Number of Quotes').click();
      await expect(alex).toHaveAttribute('aria-expanded', 'false');
      await panel.getByRole('link', { name: 'Permalink' }).click();
      await expect(panel.getByRole('heading', { name: 'Jo' })).toBeVisible();
      await expect(jo).toHaveCount(0);
    } finally {
      for (const id of ids) await page.request.delete('/api/Quotes/' + id, { headers });
    }
  });
}

test('Collapse All includes unloaded groups, preserves selection and resets for a new filter', async ({ page }) => {
  await signIn(page, 'admin');
  const pages = [];
  const items = Array.from({ length: 51 }, (_, i) => {
    const label = ['North', 'South', 'East'][Math.floor(i / 24)];
    return {
      id: String(i + 1).padStart(24, '0'), quoteText: 'Visibility fixture ' + i,
      quotedPersons: [label], group: { label, total: i < 48 ? 24 : 3 },
      submitter: 'Tester', timestamp: '2024-02-01T00:00:00Z',
    };
  });
  await page.route('**/api/Quotes/page?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('quote')) {
      const item = items.find(entry => entry.id === params.get('quote'));
      return route.fulfill({ json: { items: [{ ...item, group: null }], total: 1, hasMore: false } });
    }
    if (params.get('search') !== 'Visibility fixture') return route.continue();
    const number = Number(params.get('page'));
    pages.push(number);
    return route.fulfill({ json: {
      items: items.slice((number - 1) * 48, number * 48), total: 51, hasMore: number === 1,
    } });
  });
  await page.route('**/api/Quotes/selection/visible?*', route => route.fulfill({ json: items.map(row => row.id) }));
  await page.goto('/quotes?q=Visibility+fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('tabpanel');
  const selected = page.getByText('51 selected', { exact: true });
  await button('Edit Quotes').click();
  await expect(panel.getByRole('checkbox')).toHaveCount(48);
  await button('Collapse All').press('Space');
  await expect(button('Collapse All')).toBeFocused();
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await button('Select All Visible').click();
  await expect(selected).toBeVisible();
  await expect(button('Load More')).toBeInViewport();
  expect(pages).toEqual([1]);
  await button('North').press('Enter');
  await button('Load More').click();
  await expect(button('East')).toHaveAttribute('aria-expanded', 'false');
  await expect(button('South')).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(24);
  await page.getByRole('tab', { name: 'Table' }).click();
  await page.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name: 'Person' }).click();
  await expect(selected).toBeVisible();
  await expect(button('North')).toHaveAttribute('aria-expanded', 'true');
  await expect(button('South')).toHaveAttribute('aria-expanded', 'false');
  await panel.getByRole('link', { name: 'Permalink' }).first().click();
  await expect(button('Collapse All')).toHaveCount(0);
  await page.goBack();
  await expect(button('North')).toHaveAttribute('aria-expanded', 'true');
  await expect(button('South')).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('tab', { name: 'Kanban' }).click();
  await page.setViewportSize({ width: 320, height: 568 });
  await button('Expand All').press('Enter');
  await expect(button('Expand All')).toBeFocused();
  await expect(button('South')).toHaveAttribute('aria-expanded', 'true');
  await button('Collapse All').click();
  await page.getByRole('searchbox').fill('Seed quote 00');
  await expect(panel.locator('article')).toHaveCount(1);
  await page.getByRole('searchbox').fill('No visibility results');
  await expect(panel.getByText('No matching quotes.')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Quote Groups' })).toHaveCount(0);
});

test('shared quote URLs preserve grouping, filters and sorting through a new session and Back', async ({ page, browser }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?q=Seed+quote&channels=lounge');
  const group = (tab, name) => tab.getByRole('group', { name: 'Group Quotes' }).getByRole('button', { name });
  const sort = (tab, name) => tab.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name });
  await group(page, 'Channel').click();
  await expect(group(page, 'Channel')).toHaveAttribute('aria-pressed', 'true');
  await sort(page, 'Submitter').click();
  await sort(page, 'Submitter').click();
  await expect(page).toHaveURL(url => url.searchParams.get('descending') === 'false');
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  try {
    await restrictNetwork(context);
    const fresh = await context.newPage();
    await signIn(fresh, 'member');
    await fresh.addInitScript(() => localStorage.setItem('nerdhub-quotes', JSON.stringify({
      sort: 'quoteCount', descending: true, search: 'Local only', channels: ['general'],
      persons: [], submitters: [], from: '', through: '',
    })));
    for (const view of ['Grid', 'Table', 'Kanban']) {
      await page.getByRole('tab', { name: view }).click();
      await expect(page.getByRole('tab', { name: view })).toHaveAttribute('aria-selected', 'true');
      const shared = new URL(page.url());
      expect(shared.searchParams.get('groupBy')).toBe('channel');
      await fresh.goto(shared.href);
      await expect(fresh.getByRole('tab', { name: view })).toHaveAttribute('aria-selected', 'true');
      await expect(group(fresh, 'Channel')).toHaveAttribute('aria-pressed', 'true');
      await expect(sort(fresh, 'Submitter')).toContainText('↑');
      await expect(fresh.getByRole('searchbox')).toHaveValue('Seed quote');
      await expect(fresh.getByRole('tabpanel').getByRole('heading', { name: 'lounge' })).toBeVisible();
      await expect(fresh.getByRole('button', { name: 'lounge ×' })).toBeVisible();
    }
    await fresh.getByRole('link', { name: 'Permalink' }).first().click();
    await expect(fresh).toHaveURL(url => url.searchParams.has('quote') && !url.searchParams.has('groupBy'));
    await fresh.goBack();
    await expect(group(fresh, 'Channel')).toHaveAttribute('aria-pressed', 'true');
    await expect(fresh.getByRole('tabpanel').getByRole('heading', { name: 'lounge' })).toBeVisible();
    await fresh.goForward();
    await expect(fresh.getByRole('link', { name: 'Permalink' })).toHaveCount(1);
    await fresh.goto(new URL('/quotes?view=missing&groupBy=bad', page.url()).href);
    await expect(group(fresh, 'Person')).toHaveAttribute('aria-pressed', 'true');
    await expect(fresh.getByRole('tab', { name: 'Grid' })).toHaveAttribute('aria-selected', 'true');
    await fresh.goto(new URL('/quotes?groupBy=channel&sort=quoteCount', page.url()).href);
    await expect(group(fresh, 'Person')).toHaveAttribute('aria-pressed', 'true');
    await group(fresh, 'Submitter').click();
    await expect(fresh).toHaveURL(url => url.searchParams.get('groupBy') === 'submitter' && !url.searchParams.has('sort'));
    await sort(fresh, 'Number of Quotes').click();
    await expect(fresh).toHaveURL(url => url.searchParams.get('groupBy') === 'quotedPersons');
  } finally {
    await context.close();
  }
});

test('active quotee filters refresh after the last quote is archived or restored', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const person = 'Archive Filter Fixture';
  const saved = await page.request.post('/api/Quotes', { headers, data: {
    quoteText: 'Archive filter fixture', quotedPersons: [person],
  } });
  await expect(saved).toBeOK();
  const { id } = await saved.json();
  try {
    await page.goto('/quotes');
    const filter = page.getByRole('button', { name: 'All Quotees' });
    const option = page.getByRole('menuitemcheckbox', { name: person });
    await filter.click();
    await option.click();
    await expect(page).toHaveURL(url => url.searchParams.get('persons') === person);
    await page.keyboard.press('Escape');

    const archive = async archived => {
      const response = await page.request.put('/api/Quotes/archive', { headers, data: { ids: [id], archived } });
      await expect(response).toBeOK();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    };
    await archive(true);
    await expect(page).toHaveURL(url => !url.searchParams.has('persons'));
    await filter.click();
    await expect(option).toHaveCount(0);
    await archive(false);
    await expect(option).toBeVisible();
  } finally {
    await page.request.delete('/api/Quotes/' + id, { headers });
  }
});

test('admins preview one speaker correction, cancel safely and reload after a conflicting archived edit', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const first = 'Alex: "Hello Jo"\nJo: "Hi Alex"\nALEX: "Ambiguous"';
  const saved = await page.request.post('/api/Quotes', { headers, data: {
    quoteText: first, quotedPersons: ['Alex', 'Jo', 'Spurious'], submitter: 'Original logger',
  } });
  await expect(saved).toBeOK();
  const { id } = await saved.json();
  const path = '/api/Quotes/' + id + '/speakers';
  const read = async () => (await page.request.get(path)).json();
  const dialog = page.getByRole('dialog');
  const button = name => page.getByRole('button', { name, exact: true });
  try {
    await page.goto('/quotes?quote=' + id);
    await button('Edit Quotes').click();
    await button('Reassign Speakers').click();
    await dialog.getByLabel('Replace Alex').fill('Sam');
    await button('Preview Changes').click();
    await expect(dialog.getByText('Updated dialogue labels on lines 1.')).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText('Review the labels on lines 3');
    await button('Cancel').click();
    expect(await read()).toMatchObject({ revision: 0, quoteText: first });
    await button('Reassign Speakers').click();
    await expect(dialog.getByLabel('Replace Alex')).toHaveValue('Alex');
    await dialog.getByLabel('Replace Alex').fill(' Sam ');
    await button('Remove Speaker 3').click();
    await button('Add Speaker').click();
    await dialog.getByLabel('New Speaker').fill('Pat');
    await button('Preview Changes').click();
    await expect(dialog.getByText('Stored names · Sam, Jo, Pat')).toBeVisible();
    await button('Confirm Reassignment').click();
    await expect(page.getByText('Updated speakers for one quote.')).toBeVisible();
    const corrected = 'Sam: "Hello Jo"\nJo: "Hi Alex"\nALEX: "Ambiguous"';
    await expect(page.locator('article blockquote')).toHaveText(corrected);
    await expect(page.locator('article')).toContainText('Logged By: Original logger');
    await expect(await page.request.put('/api/Quotes/archive', { headers, data: { ids: [id], archived: true } })).toBeOK();

    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/quotes?archived=true&quote=' + id);
    await button('Edit Quotes').click();
    await button('Reassign Speakers').click();
    await dialog.getByLabel('Replace Sam').fill('Chris');
    await button('Preview Changes').click();
    await expect(button('Confirm Reassignment')).toBeVisible();
    expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const { aliasRevision } = await read();
    const conflict = await page.request.post(path + '/preview', { headers, data: {
      revision: 1, aliasRevision, updateDialogue: true,
      speakers: [{ sourceIndex: 0, name: 'Sam' }, { sourceIndex: 1, name: 'Jo' }],
    } });
    await expect(conflict).toBeOK();
    await expect(await page.request.patch(path, {
      headers, data: { revision: 1, token: (await conflict.json()).token },
    })).toBeOK();
    await button('Confirm Reassignment').click();
    await expect(dialog.getByRole('alert')).toContainText('changed');
    await button('Reload').click();
    await expect(dialog.getByLabel('Replace Sam')).toHaveValue('Sam');
    await dialog.getByLabel('Replace Sam').fill('Chris');
    await dialog.getByLabel('Update matching dialogue labels').uncheck();
    await button('Preview Changes').click();
    await expect(dialog.getByRole('status')).toContainText('lines 1, 3');
    await button('Confirm Reassignment').click();
    await expect(page.getByText('Updated speakers for one quote.')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Chris, Jo' })).toBeVisible();
    expect(await read()).toMatchObject({ revision: 3, archived: true, quoteText: corrected });
    await button('Edit Quotes').click();
    await button('Reassign Speakers').click();
    await button('Remove Speaker 2').click();
    await button('Remove Speaker 1').click();
    await expect(dialog.getByText('This quote will appear as Unknown.', { exact: false })).toBeVisible();
    await button('Preview Changes').click();
    await expect(dialog.getByText('Shown as Unknown')).toBeVisible();
    await button('Confirm Reassignment').click();
    await expect(page.getByRole('heading', { name: 'Unknown', exact: true })).toBeVisible();
    expect(await read()).toMatchObject({ revision: 4, quotedPersons: [], archived: true, quoteText: corrected });
  } finally {
    await page.request.delete('/api/Quotes/' + id, { headers });
  }
});

test('a conversation has a single permalink and one selection across both speakers', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const quoteText = 'Shared conversation with two speakers';
  const created = await page.request.post('/api/Quotes', { headers, data: {
    quoteText, submitter: 'Fixture logger', quotedPersons: ['First speaker', 'Second speaker'],
  } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  try {
    await page.goto('/quotes?q=' + encodeURIComponent(quoteText));
    const cards = page.locator('.quote-grid article');
    await expect(cards).toHaveCount(2);
    await page.getByRole('button', { name: 'Edit Quotes' }).click();
    await cards.first().getByRole('checkbox').check();
    await expect(cards.last().getByRole('checkbox')).toBeChecked();
    await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
    await cards.last().getByRole('link', { name: 'Permalink' }).click();
    await expect(cards).toHaveCount(1);
    await expect(cards).toContainText('First speaker, Second speaker');
    await expect(page.getByRole('heading', { name: 'First speaker, Second speaker' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit Quotes' }).click();
    await page.getByRole('button', { name: 'Select All Visible' }).click();
    await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
    await expect(cards.getByRole('checkbox')).toBeChecked();
  } finally {
    await page.request.delete('/api/Quotes/' + id, { headers });
  }
});

test('Select All Visible archives exactly 133 filtered submissions and restores them from a later page', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const ids = [];
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('tabpanel');
  const selected = count => page.getByText(count + ' selected', { exact: true });
  const submitter = 'submitters=Second+fixture+player';
  const save = async archived => {
    const request = page.waitForRequest(req => req.url().endsWith('/api/Quotes/archive') && req.method() === 'PUT');
    page.once('dialog', dialog => dialog.accept());
    await button(archived ? 'Archive Selected' : 'Restore Selected').click();
    const body = (await request).postDataJSON();
    expect(body.archived).toBe(archived);
    expect(body.ids.toSorted()).toEqual(ids.toSorted());
    await expect(page.getByText((archived ? 'Archived' : 'Restored') + ' 133 quotes.')).toBeVisible();
  };
  try {
    // Same stored submitter as the seed quotes, but a different mapped Discord account.
    for (let i = 0; i < 133; i++) {
      const response = await page.request.post('/api/Quotes', { headers, data: {
        quoteText: 'Filtered submission ' + i, submitter: 'Fixture submitter', discordUserId: secondDiscordId,
        quotedPersons: i === 0 ? ['Alice', 'Bob'] : ['Alice'],
      } });
      await expect(response).toBeOK();
      ids.push((await response.json()).id);
    }
    await page.goto('/quotes?' + submitter);
    await button('Edit Quotes').click();
    await expect(panel.getByRole('checkbox')).toHaveCount(48);
    await expect(button('Select All Visible')).toHaveAccessibleDescription(/all 133 matches across pages/);
    await page.getByLabel('Select All Quotes by Person').selectOption('Legacy');
    await expect(selected(1)).toBeVisible();
    await button('Select All Visible').click();
    await expect(selected(133)).toBeVisible();
    await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(48);
    await button('Load More').scrollIntoViewIfNeeded();
    await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(96);
    await panel.getByRole('checkbox').last().uncheck();
    await expect(selected(132)).toBeVisible();
    await button('Select All Visible').click();
    await expect(selected(133)).toBeVisible();
    await save(true);
    await expect(panel.getByText('No matching quotes.')).toBeVisible();
    await expect(button('Select All Visible')).toBeDisabled();

    await page.goto('/quotes?archived=true&view=kanban&' + submitter);
    const archivedColumn = page.locator('.kanban-cards').first();
    await expect(archivedColumn.locator('article')).toHaveCount(48);
    await archivedColumn.press('End');
    await expect(archivedColumn.locator('article')).toHaveCount(96);
    await expect(page.getByRole('navigation', { name: 'Results Pages' })).toHaveCount(0);

    await page.goto('/quotes?archived=true&view=table&page=3&' + submitter);
    await button('Edit Quotes').click();
    await expect(panel.getByRole('checkbox')).toHaveCount(38);
    await button('Select All Visible').click();
    await expect(selected(133)).toBeVisible();
    await save(false);
  } finally {
    for (const id of ids) await page.request.delete('/api/Quotes/' + id, { headers });
  }
});

test('Select All Visible rejects stale counts and cancels pending selections when filters change', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/quotes?q=Seed+quote');
  await page.getByRole('button', { name: 'Edit Quotes' }).click();
  const select = page.getByRole('button', { name: 'Select All Visible' });
  const archive = page.getByRole('button', { name: 'Archive Selected' });
  const endpoint = '**/api/Quotes/selection/visible?*';
  await page.route(endpoint, route => route.fulfill({ json: [] }), { times: 1 });
  await select.click();
  await expect(page.getByRole('alert')).toContainText('The matching quotes changed');
  await expect(archive).toBeDisabled();

  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    const response = await route.fetch();
    await wait;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await select.click();
    await expect(page.getByText('Selecting…', { exact: true })).toBeVisible();
    await expect(select).toBeDisabled();
    await page.getByRole('searchbox').fill('Seed quote 00');
    await expect(page.getByRole('tabpanel').getByRole('checkbox')).toHaveCount(1);
  } finally {
    release();
  }
  await expect(page.getByText('0 selected', { exact: true })).toBeVisible();
  await expect(archive).toBeDisabled();
  await select.click();
  await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('checkbox')).toBeChecked();
});

test('a long grid combines overlapping batches and drops a pending load after a filter change', async ({ page }) => {
  await signIn(page, 'member');
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const pages = [];
  await page.route('**/api/Quotes/page?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('search') !== 'Long list') return route.continue();
    const number = Number(params.get('page'));
    pages.push(number);
    if (number === 5) await wait;
    // An item from the last page shows up again after another quote was added.
    const start = (number - 1) * 48 - (number > 1 ? 1 : 0);
    const items = Array.from({ length: 48 }, (_, i) => ({
      id: (start + i).toString(16).padStart(24, '0'), quoteText: 'Long list ' + (start + i),
      quotedPersons: ['Test person'], group: { label: 'Test person', total: 269 },
      submitter: 'Historical name', timestamp: '2024-02-01T00:00:00Z',
    }));
    await route.fulfill({ json: { items, total: number === 1 ? 269 : null, hasMore: true } });
  });
  await page.goto('/quotes?q=Long+list');
  const cards = page.locator('.quote-grid article');
  await expect(cards).toHaveCount(48);
  const more = page.getByRole('button', { name: 'Load More' });
  for (const expected of [95, 143, 191]) {
    await more.scrollIntoViewIfNeeded();
    await expect(cards).toHaveCount(expected);
  }
  await expect(page.getByRole('heading', { name: 'Test person' })).toHaveCount(1);
  await expect(page.getByText('269 Quotes', { exact: true })).toBeVisible();
  await more.scrollIntoViewIfNeeded();
  await expect(page.getByText('Loading more quotes…')).toBeVisible();
  await expect(more).toHaveCount(0);
  expect(pages).toEqual([1, 2, 3, 4, 5]);
  await page.getByRole('searchbox').fill('Seed quote 00');
  await expect(cards).toHaveCount(1);
  release();
  await expect(cards.first()).toContainText('Seed quote 00');
  await expect(more).toHaveCount(0);
});

test('the quote grid appends to the same person, restores Back and retains Table paging', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?q=Seed+quote');
  const cards = page.locator('.quote-grid article');
  const alice = page.locator('.quote-group').filter({ has: page.getByRole('heading', { name: 'Alice' }) });
  await expect(cards).toHaveCount(48);
  await expect(cards.first()).toContainText('Logged By: First fixture player');
  await expect(alice.locator('article')).toHaveCount(22);
  await expect(alice.getByText('26 Quotes', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Load More' }).scrollIntoViewIfNeeded();
  await expect(cards).toHaveCount(52);
  await expect(alice).toHaveCount(1);
  await expect(alice.locator('article')).toHaveCount(26);
  const last = cards.last().getByRole('link', { name: 'Permalink' });
  await last.scrollIntoViewIfNeeded();
  const position = await page.evaluate(() => window.scrollY);
  await last.click();
  await expect(cards).toHaveCount(1);
  await page.goBack();
  await expect(cards).toHaveCount(52);
  await expect(last).toBeInViewport();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(position, -1);
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load More' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'First Page' }).click();
  await expect(page.getByRole('link', { name: 'Archived Quotes' })).toHaveCount(0);
  await page.goto('/quotes?archived=true');
  await expect(page.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible();
  await expect(cards).toHaveCount(0);
});

function boardCard(index, label, total) {
  return {
    id: String(index).padStart(24, '0'), quoteText: 'Board fixture ' + index, quotedPersons: [label],
    group: { label, total }, submitter: 'Tester', timestamp: '2024-02-01T00:00:00Z',
  };
}

test('Kanban loads at both edges, joins split columns and restores both scroll positions', async ({ page }) => {
  await signIn(page, 'member');
  const pages = [];
  const placements = [
    ...Array.from({ length: 53 }, (_, i) => boardCard(i, 'Speaker ' + i, 1)),
    ...Array.from({ length: 97 }, (_, i) => boardCard(i + 53, 'Tall', 98)),
    ...['Tall', 'Partner'].map(name => ({
      ...boardCard(150, name, name === 'Tall' ? 98 : 1), quotedPersons: ['Tall', 'Partner'],
    })),
  ];
  await page.route('**/api/Quotes/page?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.has('quote')) {
      const item = placements.find(entry => entry.id === params.get('quote'));
      return route.fulfill({ json: { items: [{ ...item, group: null }], total: 1, hasMore: false } });
    }
    if (params.get('search') !== 'Board fixture') return route.continue();
    const number = Number(params.get('page'));
    pages.push(number);
    // A new quote arrived just before page three, repeating the last item of page two.
    const start = (number - 1) * 48 - (number >= 3 ? 1 : 0);
    await route.fulfill({ json: {
      items: placements.slice(start, start + 48), total: number === 1 ? 151 : null,
      groupedTotal: 152, hasMore: number < 4,
    } });
  });
  await page.goto('/quotes?view=kanban&q=Board+fixture');
  const board = page.getByRole('region', { name: 'Quote Columns' });
  const tall = board.getByRole('group', { name: 'Tall' });
  const slide = () => board.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect(board.locator('article')).toHaveCount(48);
  await expect(page.getByRole('navigation', { name: 'Results Pages' })).toHaveCount(0);
  await slide();
  await expect(tall.locator('article')).toHaveCount(43);
  await slide();
  await expect(tall.locator('article')).toHaveCount(90);
  await tall.press('End');
  await expect(tall.locator('article')).toHaveCount(98);
  await expect(board.getByText('"Board fixture 150"', { exact: true })).toHaveCount(2);
  await expect(page.locator('.library-heading')).toContainText('151/151 Quotes');
  expect(pages).toEqual([1, 2, 3, 4]);

  const link = tall.getByRole('link', { name: 'Permalink' }).last();
  await link.scrollIntoViewIfNeeded();
  const x = await board.evaluate(element => element.scrollLeft);
  const y = await tall.evaluate(element => element.scrollTop);
  expect(x).toBeGreaterThan(1000);
  expect(y).toBeGreaterThan(1000);
  await link.click();
  await expect(page.locator('.quote-grid article')).toHaveCount(1);
  await page.goBack();
  await expect(board.locator('article')).toHaveCount(152);
  await expect.poll(() => board.evaluate(element => element.scrollLeft)).toBeCloseTo(x, -1);
  await expect.poll(() => tall.evaluate(element => element.scrollTop)).toBeCloseTo(y, -1);
  await expect(link).toBeInViewport();
});

test('Kanban requests a batch once when both scroll triggers meet', async ({ page }) => {
  await signIn(page, 'member');
  const requests = [];
  await page.route('**/api/Quotes/page?*', async route => {
    const number = Number(new URL(route.request().url()).searchParams.get('page'));
    requests.push(number);
    const items = Array.from({ length: 48 }, (_, i) => {
      const index = (number - 1) * 48 + i;
      return index < 47 ? boardCard(index, 'Speaker ' + index, 1) : boardCard(index, 'Long', 97);
    });
    await route.fulfill({ json: { items, total: 144, hasMore: number < 3 } });
  });
  await page.goto('/quotes?view=kanban');
  const board = page.getByRole('region', { name: 'Quote Columns' });
  await expect(board.locator('article')).toHaveCount(48);
  await expect(board.getByRole('group', { name: 'Long' })).toHaveAttribute('tabindex', '0');
  // The last column's only loaded card and the right edge become visible together.
  await board.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await expect(board.locator('article')).toHaveCount(96);
  await page.getByRole('button', { name: 'Collapse All' }).click();
  await expect(board.locator('article')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load More' })).toBeVisible();
  expect(requests).toEqual([1, 2]);
});

test.describe('touch Kanban', () => {
  test.use({ hasTouch: true });
  test('a long column retries when collapsed, waits for explicit loading and cancels stale results', async ({ page }) => {
    await signIn(page, 'member');
    await page.setViewportSize({ width: 375, height: 667 });
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    const pages = [];
    await page.route('**/api/Quotes/page?*', async route => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('sort') === 'quotedPersons') {
        return route.fulfill({ json: { items: [boardCard(999, 'Sorted', 1)], total: 1, hasMore: false } });
      }
      const number = Number(params.get('page'));
      if (number === 2 && !pages.includes(2)) {
        pages.push(number);
        return route.fulfill({ status: 503 });
      }
      pages.push(number);
      if (number === 4) await wait;
      const items = Array.from({ length: 48 }, (_, i) => boardCard((number - 1) * 48 + i, 'Solo', 192));
      await route.fulfill({ json: { items, total: 192, hasMore: number < 4 } });
    });
    const button = name => page.getByRole('button', { name, exact: true });
    const column = page.locator('.kanban-cards');
    try {
      await page.goto('/quotes?view=kanban&q=Board+fixture');
      await expect(column.locator('article')).toHaveCount(48);
      await column.press('End');
      await expect(page.getByRole('alert')).toContainText('Couldn’t load more quotes');
      await button('Collapse All').tap();
      await expect(column).toHaveCount(0);
      await button('Retry').tap();
      await expect(page.getByText('96 quote cards loaded')).toBeVisible();
      await expect(button('Load More')).toBeInViewport();
      expect(pages).toEqual([1, 2, 2]);
      await button('Load More').tap();
      await expect(page.getByText('144 quote cards loaded')).toBeVisible();
      await expect(column).toHaveCount(0);
      await button('Expand All').tap();
      await expect(column.locator('article')).toHaveCount(144);
      await column.press('End');
      await expect(page.getByText('Loading more quotes…')).toBeVisible();
      await button('Filters and Sort').tap();
      await page.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name: 'Person' }).tap();
      await button('Close').tap();
      await expect(column.locator('article')).toHaveCount(1);
    } finally {
      release();
    }
    await expect(column).toContainText('Board fixture 999');
    await expect(button('Load More')).toHaveCount(0);
    expect(pages).toEqual([1, 2, 2, 3, 4]);
  });
});

test('admins can merge speakers, select beyond the loaded grid, archive with exceptions, restore and undo', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const route = '/api/Quotes/speakers';
  const live = await (await page.request.get('/api/Quotes/selection?person=Alice')).json();
  const other = await (await page.request.get('/api/Quotes/selection?person=Bob')).json();
  const ids = [...new Set([...live, ...other])];
  try {
    const button = name => page.getByRole('button', { name, exact: true });
    const panel = page.getByRole('tabpanel');
    const dialog = page.getByRole('dialog');
    const accept = async name => {
      page.once('dialog', prompt => prompt.accept());
      await button(name).click();
    };
    await page.goto('/quotes?q=Seed+quote');
    await button('Edit Quotes').click();
    await button('Merge Speakers').click();
    await dialog.getByLabel('Alias to Merge').selectOption('Bob');
    await dialog.getByLabel('Name to Keep').selectOption('Alice');
    await accept('Merge Names');
    await expect(dialog.getByText('Merged Bob into Alice.')).toBeVisible();
    await expect(button('Close')).toBeEnabled();
    await button('Close').click();
    await expect(panel.getByText('52 Quotes', { exact: true })).toBeVisible();
    await expect(panel.getByRole('checkbox')).toHaveCount(48);
    await button('Select All By Alice').click();
    await expect(page.getByText(ids.length + ' selected', { exact: true })).toBeVisible();
    const exception = panel.getByRole('checkbox').first();
    await expect(exception).toBeChecked();
    await exception.uncheck();
    await expect(page.getByText((ids.length - 1) + ' selected', { exact: true })).toBeVisible();
    await accept('Archive Selected');
    await expect(page.getByText('Archived ' + (ids.length - 1) + ' quotes.')).toBeVisible();
    await expect(panel.locator('article')).toHaveCount(1);
    await page.getByRole('link', { name: 'Archived Quotes' }).click();
    await expect(panel.getByRole('heading', { name: 'Alice' })).toBeVisible();
    await expect(panel.getByRole('link', { name: 'Permalink' }).first()).toHaveAttribute('href', /archived=true&quote=/);
    await button('Edit Quotes').click();
    await page.getByLabel('Select All Quotes by Person').selectOption('Alice');
    await expect(page.getByText((ids.length - 1) + ' selected', { exact: true })).toBeVisible();
    await accept('Restore Selected');
    await expect(page.getByText('Restored ' + (ids.length - 1) + ' quotes.')).toBeVisible();
    await expect(panel.locator('article')).toHaveCount(0);
    await button('Merge Speakers').click();
    await accept('Undo Merge for Bob');
    await expect(dialog.getByText('Restored Bob as a separate speaker.')).toBeVisible();
    await button('Close').click();
    await page.getByRole('link', { name: 'Active Quotes' }).click();
    await expect(panel.getByRole('heading', { name: 'Bob' })).toBeVisible();
  } finally {
    // Leave the shared disposable fixture ready for later specs even after a failure.
    await page.request.put('/api/Quotes/archive', { headers, data: { ids, archived: false } });
    const { revision, rules } = await (await page.request.get(route)).json();
    if (rules.some(rule => rule.source === 'Bob')) {
      await page.request.put(route, { headers, data: { source: 'Bob', target: null, revision } });
    }
  }
});
