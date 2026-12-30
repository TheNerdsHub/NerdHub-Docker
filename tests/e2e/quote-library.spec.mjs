import { test, expect } from '@playwright/test';
import { answerConfirmation, restrictNetwork, secondDiscordId, signIn } from './support.mjs';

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

function quoteFixture(index, ...quotedPersons) {
  return {
    id: String(index + 1).padStart(24, '0'), quoteText: 'Board fixture ' + index, quotedPersons,
    submitter: 'Tester', timestamp: '2024-02-01T00:00:00Z',
  };
}

function quoteLibrary(items) {
  const groups = new Map();
  items.forEach((item, i) => {
    for (const label of item.quotedPersons) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(i);
    }
  });
  return { items, groups: Array.from(groups, ([label, indexes]) => ({ label, indexes })), unfilteredTotal: items.length };
}

async function mockLibrary(page, items) {
  const requests = [];
  await page.route('**/api/Quotes/page?*', route => {
    const id = new URL(route.request().url()).searchParams.get('quote');
    if (!id) return route.continue();
    return route.fulfill({ json: { items: items.filter(item => item.id === id), total: 1, hasMore: false } });
  });
  await page.route('**/api/Quotes/library?*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('search') !== 'Board fixture') return route.continue();
    expect(params.has('page')).toBe(false);
    requests.push(params.get('sort'));
    return route.fulfill({ json: quoteLibrary(items) });
  });
  return requests;
}

test('a late sort keeps keyboard focus on the moved quote group', async ({ page }) => {
  await signIn(page, 'member');
  const items = [quoteFixture(0, 'Alex'), quoteFixture(1, 'Jo')];
  await mockLibrary(page, items);
  await page.goto('/quotes?q=Board+fixture');
  const groups = page.getByRole('tabpanel').locator('.quote-group-toggle');
  await expect(groups).toHaveText([/Alex/, /Jo/]);
  for (const name of ['Alex', 'Jo']) {
    const toggle = page.getByRole('tabpanel').getByRole('button', { name, exact: true });
    await page.route('**/api/Quotes/library?*', async route => {
      // The member tabs into the results before the new order arrives.
      await toggle.focus();
      await route.fulfill({ json: quoteLibrary(items.reverse()) });
    }, { times: 1 });
    await page.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name: 'Person' }).click();
    await expect(groups.last()).toContainText(name);
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  }
});

test('Collapse All includes every group, preserves selection and resets for a new filter', async ({ page }) => {
  await signIn(page, 'admin');
  const items = Array.from({ length: 51 }, (_, i) => quoteFixture(i, ['North', 'South', 'East'][Math.floor(i / 24)]));
  const requests = await mockLibrary(page, items);
  await page.route('**/api/Quotes/selection/visible?*', route => route.fulfill({ json: items.map(row => row.id) }));
  await page.goto('/quotes?q=Board+fixture');
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('tabpanel');
  const selected = page.getByText('24 selected', { exact: true });
  await button('Edit Quotes').click();
  await expect(panel.getByRole('checkbox')).toHaveCount(51);
  await button('Collapse All').press('Space');
  await expect(button('Collapse All')).toBeFocused();
  await expect(panel.getByRole('checkbox')).toHaveCount(0);
  await expect(button('Select All Visible')).toBeDisabled();
  await expect(button('Load More')).toHaveCount(0);
  expect(requests).toEqual(['timestamp']);
  await button('North').press('Enter');
  await button('Select All Visible').click();
  await expect(selected).toBeVisible();
  await expect(button('East')).toHaveAttribute('aria-expanded', 'false');
  await expect(button('South')).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(24);
  await page.getByRole('tab', { name: 'Table' }).click();
  await page.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name: 'Person' }).click();
  await expect(selected).toBeVisible();
  await expect(button('North')).toHaveAttribute('aria-expanded', 'true');
  await expect(button('South')).toHaveAttribute('aria-expanded', 'false');
  await button('East').click();
  await button('Select All Visible').click();
  await expect(page.getByText('27 selected', { exact: true })).toBeVisible();
  await button('East').click();
  await button('Select All Visible').click();
  await expect(selected).toBeVisible();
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

test('members can decline or confirm the archive warning and read archived quotes without editing', async ({ page, browser }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const text = 'Archived quote visible to members';
  const saved = await page.request.post('/api/Quotes', { headers, data: {
    quoteText: text, quotedPersons: ['Former member'], submitter: 'Fixture admin',
  } });
  await expect(saved).toBeOK();
  const { id } = await saved.json();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 720 } });
  try {
    await expect(await page.request.put('/api/Quotes/archive', { headers, data: { ids: [id], archived: true } })).toBeOK();
    await restrictNetwork(context);
    const member = await context.newPage();
    const archivedReads = [];
    member.on('request', request => {
      if (request.url().includes('/api/Quotes/archived/')) archivedReads.push(request.url());
    });
    const open = member.getByRole('button', { name: 'Archived Quotes' });
    await member.goto(new URL('/quotes?archived=true', page.url()).href);
    await expect(member.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
    await expect(open).toHaveCount(0);
    await signIn(member, 'member');
    await member.goto(new URL('/quotes', page.url()).href);
    const dialog = member.getByRole('dialog', { name: 'Are You Sure?' });
    const no = dialog.getByRole('button', { name: 'No', exact: true });
    await open.click();
    const paragraphs = [
      'These quotes were archived because they relate to former members of the friend group.',
      'They’re excluded from Quote of the Day and can’t be accessed through the Discord bot.',
    ];
    await expect(dialog).toHaveAccessibleDescription(paragraphs.join(' '));
    await expect(dialog.locator('p')).toHaveText(paragraphs);
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(no).toBeFocused();
    await expect(no).toBeInViewport();
    await dialog.screenshot({ path: '/artifacts/archive-confirmation.png' });
    await no.click();
    await expect(open).toBeFocused();
    await open.press('Enter');
    await member.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(member).toHaveURL(/\/quotes$/);
    expect(archivedReads).toEqual([]);
    await open.click();
    await dialog.getByRole('button', { name: 'Yes' }).click();
    await expect(member.getByRole('heading', { name: 'Archived Quotes' })).toBeVisible();
    const card = member.locator('article').filter({ hasText: text });
    await expect(card).toBeVisible();
    await expect(member.getByRole('button', { name: 'Edit Quotes' })).toHaveCount(0);
    await card.getByRole('link', { name: 'Permalink' }).click();
    await expect(member).toHaveURL(url => url.searchParams.get('quote') === id && url.searchParams.get('archived') === 'true');
    await expect(card).toBeVisible();
    await expect(member.getByRole('button', { name: /Edit Quotes|Reassign|Restore Selected/ })).toHaveCount(0);
    await member.getByRole('link', { name: 'Active Quotes' }).click();
    await expect(member.getByRole('heading', { name: 'Quote Library' })).toBeVisible();
    await expect(card).toHaveCount(0);
  } finally {
    await context.close();
    await page.request.delete('/api/Quotes/' + id, { headers });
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

test('Select All Visible counts 133 unique submissions and restores them from a legacy link', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const ids = [];
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('tabpanel');
  const selected = count => page.getByText(count + ' selected', { exact: true });
  const submitter = 'submitters=Second+fixture+player';
  const save = async archived => {
    const request = page.waitForRequest(req => req.url().endsWith('/api/Quotes/archive') && req.method() === 'PUT');
    await button(archived ? 'Archive Selected' : 'Restore Selected').click();
    await answerConfirmation(page, 'Yes', archived ? /Archive 133 quotes/ : /Restore 133 quotes/);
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
    await expect(panel.getByRole('checkbox')).toHaveCount(134);
    await expect(button('Select All Visible')).toHaveAccessibleDescription(/133 quotes in expanded groups/);
    await button('Alice').click();
    await button('Select All Visible').click();
    await expect(selected(1)).toBeVisible();
    await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(1);
    await button('Alice').click();
    await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(2);
    await button('Clear').click();
    await page.getByLabel('Select All Quotes by Person').selectOption('Legacy');
    await expect(selected(1)).toBeVisible();
    await button('Select All Visible').click();
    await expect(selected(133)).toBeVisible();
    await expect(panel.getByRole('checkbox', { checked: true })).toHaveCount(134);
    await expect(button('Load More')).toHaveCount(0);
    await panel.getByRole('checkbox').last().uncheck();
    await expect(selected(132)).toBeVisible();
    await button('Select All Visible').click();
    await expect(selected(133)).toBeVisible();
    await save(true);
    await expect(panel.getByText('No matching quotes.')).toBeVisible();
    await expect(button('Select All Visible')).toBeDisabled();

    await page.goto('/quotes?archived=true&view=kanban&' + submitter);
    const archivedColumn = page.locator('.kanban-cards').first();
    await expect(archivedColumn.locator('article')).toHaveCount(133);
    await archivedColumn.press('End');
    await expect(archivedColumn.locator('article').last()).toBeInViewport();
    await expect(page.getByRole('navigation', { name: 'Results Pages' })).toHaveCount(0);

    await page.goto('/quotes?archived=true&view=table&page=3&' + submitter);
    await button('Edit Quotes').click();
    await expect(panel.getByRole('checkbox')).toHaveCount(134);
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

test('3,362 quotes load in one request and a collapsed library revalidates quietly', async ({ page }) => {
  await signIn(page, 'member');
  const total = 3362;
  const items = Array.from({ length: total }, (_, i) => quoteFixture(i, 'Speaker ' + (i % 47)));
  const validations = [];
  await page.route('**/api/Quotes/library?*', async route => {
    const request = route.request();
    expect(new URL(request.url()).searchParams.has('page')).toBe(false);
    validations.push(request.headers()['if-none-match']);
    const initial = validations.length === 1;
    return route.fulfill({
      headers: { ETag: initial ? 'W/"first"' : 'W/"next"' },
      json: quoteLibrary(initial ? items : [...items, quoteFixture(total, 'New speaker')]),
    });
  });
  await page.goto('/quotes');
  const cards = page.locator('.quote-grid article');
  await expect(cards).toHaveCount(total);
  await expect(page.locator('.library-heading')).toContainText('3362/3362 Quotes');
  await expect(page.locator('.quote-group')).toHaveCount(47);
  await page.getByRole('button', { name: 'Collapse All' }).click();
  await expect(cards).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load More' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const added = page.getByRole('button', { name: 'New speaker' });
  await expect(added).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText(/Loading.*quotes/)).toHaveCount(0);
  await expect(page.locator('.library-heading')).toContainText('3363/3363 Quotes');
  await added.click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText('Board fixture 3362');
  expect(validations).toEqual([undefined, 'W/"first"']);
});

test('a single slow request is canceled when the search changes', async ({ page }) => {
  await signIn(page, 'member');
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  await page.route('**/api/Quotes/library?*', async route => {
    if (new URL(route.request().url()).searchParams.get('search') !== 'Long list') return route.continue();
    await wait;
    await route.fulfill({ json: quoteLibrary([quoteFixture(0, 'Old results')]) });
  });
  await page.goto('/quotes?q=Long+list');
  const status = page.getByRole('tabpanel').getByRole('status');
  try {
    await expect(status).toHaveText('Loading quotes…');
    await page.getByRole('searchbox').fill('Seed quote 00');
    await expect(page.locator('.quote-grid article')).toHaveCount(1);
  } finally {
    release();
  }
  await expect(page.locator('.quote-grid article')).toContainText('Seed quote 00');
  await expect(status).toHaveCount(0);
});

test('the full quote grid restores Back and reuses the same results in Table', async ({ page }) => {
  await signIn(page, 'member');
  const responses = [];
  page.on('response', response => {
    if (new URL(response.url()).pathname === '/api/Quotes/library') responses.push(response);
  });
  await page.goto('/quotes?q=Seed+quote');
  const cards = page.locator('.quote-grid article');
  const alice = page.locator('.quote-group').filter({ has: page.getByRole('heading', { name: 'Alice' }) });
  await expect(cards).toHaveCount(52);
  await expect(cards.first()).toContainText('Logged By: First fixture player');
  await expect(alice.getByText('26 Quotes', { exact: true })).toBeVisible();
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
  await expect(page.locator('tbody tr')).toHaveCount(52);
  await expect(page.getByRole('button', { name: 'Load More' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Results Pages' })).toHaveCount(0);
  expect(responses).toHaveLength(2);
  const [initial, validated] = responses;
  expect(initial.status()).toBe(200);
  expect(initial.headers().etag).toBeTruthy();
  expect(validated.request().headers()['if-none-match']).toBe(initial.headers().etag);
  // WebKit reports a synthesized 200 for a successful 304 revalidation.
  if (validated.status() !== 304) expect((await validated.request().sizes()).responseBodySize).toBe(0);
  await expect(page.getByRole('button', { name: 'Archived Quotes' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Quotes' })).toHaveCount(0);
});

test('Kanban loads every column and restores both scroll positions', async ({ page }) => {
  await signIn(page, 'member');
  const requests = await mockLibrary(page, [
    ...Array.from({ length: 53 }, (_, i) => quoteFixture(i, 'Speaker ' + i)),
    ...Array.from({ length: 97 }, (_, i) => quoteFixture(i + 53, 'Tall')),
    quoteFixture(150, 'Tall', 'Partner'),
  ]);
  await page.goto('/quotes?view=kanban&q=Board+fixture');
  const board = page.getByRole('region', { name: 'Quote Columns' });
  const tall = board.getByRole('group', { name: 'Tall' });
  await expect(board.locator('article')).toHaveCount(152);
  await expect(tall).toHaveAttribute('tabindex', '0');
  await expect(tall.locator('article')).toHaveCount(98);
  await board.evaluate(element => { element.scrollLeft = element.scrollWidth; });
  await tall.press('End');
  await expect(board.getByText('"Board fixture 150"', { exact: true })).toHaveCount(2);
  await expect(page.locator('.library-heading')).toContainText('151/151 Quotes');
  expect(requests).toEqual(['timestamp']);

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

test.describe('touch Kanban', () => {
  test.use({ hasTouch: true });
  test('a mobile retry loads the whole column, including when switching views while collapsed', async ({ page }) => {
    await signIn(page, 'member');
    await page.setViewportSize({ width: 375, height: 667 });
    const items = Array.from({ length: 192 }, (_, i) => quoteFixture(i, 'Solo'));
    const requests = await mockLibrary(page, items);
    await page.route('**/api/Quotes/library?*', route => route.fulfill({ status: 503 }), { times: 1 });
    const button = name => page.getByRole('button', { name, exact: true });
    await page.goto('/quotes?view=kanban&q=Board+fixture');
    await expect(page.getByRole('alert')).toContainText('Quotes could not be loaded');
    await button('Try Again').tap();
    await expect(page.locator('.kanban-cards article')).toHaveCount(192);
    await button('Collapse All').tap();
    await expect(page.locator('.kanban-cards')).toHaveCount(0);
    await button('Filters and Sort').tap();
    await page.getByRole('tab', { name: 'Grid' }).tap();
    await button('Close').tap();
    await expect(button('Solo')).toHaveAttribute('aria-expanded', 'false');
    await button('Expand All').tap();
    await expect(page.locator('.quote-grid article')).toHaveCount(192);
    await expect(button('Load More')).toHaveCount(0);
    expect(requests).toEqual(['timestamp']);
  });
});

test('admins can merge speakers, select across the full grid, archive with exceptions, restore and undo', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const route = '/api/Quotes/speakers';
  const live = await (await page.request.get('/api/Quotes/selection?person=Alice')).json();
  const other = await (await page.request.get('/api/Quotes/selection?person=Bob')).json();
  const ids = [...new Set([...live, ...other])];
  try {
    const button = name => page.getByRole('button', { name, exact: true });
    const panel = page.getByRole('tabpanel');
    const dialog = page.getByRole('dialog', { name: 'Merge Speakers' });
    await page.goto('/quotes?q=Seed+quote');
    await button('Edit Quotes').click();
    await button('Merge Speakers').click();
    await dialog.getByLabel('Alias to Merge').selectOption('Bob');
    await dialog.getByLabel('Name to Keep').selectOption('Alice');
    await button('Merge Names').press('Enter');
    await answerConfirmation(page, 'Escape', /Merge “Bob” into “Alice”/);
    await expect(button('Merge Names')).toBeFocused();
    await expect(dialog.getByLabel('Alias to Merge')).toHaveValue('Bob');
    await expect(dialog.getByLabel('Name to Keep')).toHaveValue('Alice');
    await button('Merge Names').click();
    await answerConfirmation(page, 'Yes', /Merge “Bob” into “Alice”/);
    await expect(dialog.getByText('Merged Bob into Alice.')).toBeVisible();
    await expect(button('Close')).toBeEnabled();
    await button('Close').click();
    await expect(panel.getByText('52 Quotes', { exact: true })).toBeVisible();
    await expect(panel.getByRole('checkbox')).toHaveCount(52);
    await button('Select All By Alice').click();
    await expect(page.getByText(ids.length + ' selected', { exact: true })).toBeVisible();
    const exception = panel.getByRole('checkbox').first();
    await expect(exception).toBeChecked();
    await exception.uncheck();
    await expect(page.getByText((ids.length - 1) + ' selected', { exact: true })).toBeVisible();
    await button('Archive Selected').click();
    await answerConfirmation(page, 'Yes', /Archive \d+ quotes.*Signed-in members.*Quote of the Day/);
    await expect(page.getByText('Archived ' + (ids.length - 1) + ' quotes.')).toBeVisible();
    await expect(panel.locator('article')).toHaveCount(1);
    await page.getByRole('button', { name: 'Archived Quotes' }).click();
    await answerConfirmation(page, 'Yes', /former\s+members/);
    await expect(panel.getByRole('heading', { name: 'Alice' })).toBeVisible();
    await expect(panel.getByRole('link', { name: 'Permalink' }).first()).toHaveAttribute('href', /archived=true&quote=/);
    await button('Edit Quotes').click();
    await page.getByLabel('Select All Quotes by Person').selectOption('Alice');
    await expect(page.getByText((ids.length - 1) + ' selected', { exact: true })).toBeVisible();
    await button('Restore Selected').click();
    await answerConfirmation(page, 'Yes', /Restore \d+ quotes.*Quote of the Day/);
    await expect(page.getByText('Restored ' + (ids.length - 1) + ' quotes.')).toBeVisible();
    await expect(panel.locator('article')).toHaveCount(0);
    await button('Merge Speakers').click();
    await button('Undo Merge for Bob').click();
    await answerConfirmation(page, 'Yes', /Undo the merge for “Bob”/);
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
