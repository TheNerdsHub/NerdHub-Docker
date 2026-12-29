import { test, expect } from '@playwright/test';
import { restrictNetwork, secondDiscordId, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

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

test('the quote grid appends to the same person, restores Back and retains Table and Kanban paging', async ({ page }) => {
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
  for (const view of ['Table', 'Kanban']) {
    await page.getByRole('tab', { name: view }).click();
    await expect(page.getByText('Page 1 of 2')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load More' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Page 2 of 2')).toBeVisible();
    await page.getByRole('button', { name: 'First Page' }).click();
  }
  await expect(page.getByRole('link', { name: 'Archived Quotes' })).toHaveCount(0);
  await page.goto('/quotes?archived=true');
  await expect(page.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible();
  await expect(cards).toHaveCount(0);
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
