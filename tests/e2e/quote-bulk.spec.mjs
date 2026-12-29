import { test, expect } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

async function withQuotes(page, exercise) {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const ids = [];
  const add = async (quoteText, quotedPersons) => {
    const result = await page.request.post('/api/Quotes', { headers, data: {
      quoteText, quotedPersons, submitter: 'Bulk quote fixture',
    } });
    await expect(result).toBeOK();
    const { id } = await result.json();
    ids.push(id);
    return id;
  };
  const read = async id => {
    const result = await page.request.get('/api/Quotes/' + id + '/speakers');
    await expect(result).toBeOK();
    return result.json();
  };
  const archive = async (ids, archived) => {
    const result = await page.request.put('/api/Quotes/archive', { headers, data: { ids, archived } });
    await expect(result).toBeOK();
  };
  try {
    await exercise({ add, read, archive });
  } finally {
    for (const id of ids) await page.request.delete('/api/Quotes/' + id, { headers });
  }
}

function controls(page) {
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Reassign Selected Speakers' });
  const begin = async () => {
    await button('Reassign Selected').click();
    await dialog.getByLabel('Find speaker').selectOption('Me');
    await dialog.getByLabel('Replace with').fill('Bailey');
  };
  return { button, dialog, begin };
}

test('bulk preview and confirmation cover only the selected run, including other pages and shared quotes', async ({ page }) => {
  await withQuotes(page, async ({ add, read }) => {
    const { button, dialog, begin } = controls(page);
    const shared = await add('Me: "Bulk run shared"\nCharlie: “Me!”\nMe: unquoted', ['Me', 'Charlie']);
    const combined = await add('Me: "Bulk run combined"', ['Me', 'Charlie', 'Bailey']);
    const unmatched = await add('Charlie: "Bulk run guest"', ['Charlie']);
    for (let i = 0; i < 50; i++) await add('Me: "Bulk run row ' + i + '"', ['Me', 'Charlie']);
    const outside = await add('Me: "Another collection"', ['Me']);
    await page.goto('/quotes?q=Bulk+run&groupBy=submitter&view=table&page=2');
    await button('Edit Quotes').click();
    await expect(button('Reassign Selected')).toBeDisabled();
    await button('Select All Visible').click();
    await expect(page.getByText('53 selected', { exact: true })).toBeVisible();
    const except = page.locator('tbody tr').filter({ hasText: 'Bulk run row' }).first();
    const href = await except.getByRole('link', { name: 'Permalink' }).getAttribute('href');
    const excluded = new URL(href, page.url()).searchParams.get('quote');
    await except.getByRole('checkbox').uncheck();
    await expect(page.getByText('52 selected', { exact: true })).toBeVisible();
    await begin();
    await button('Preview Changes').click();
    await expect(dialog.getByRole('status')).toContainText('51 of 52 selected quotes will change.');
    await expect(dialog.getByRole('status')).toContainText('Repeated names will be combined in 1 quote.');
    const first = dialog.getByRole('article').first();
    await expect(first.getByText('Bailey, Charlie', { exact: true })).toBeVisible();
    await expect(first.locator('blockquote').last()).toHaveText('Bailey: "Bulk run shared"\nCharlie: “Me!”\nMe: unquoted');
    await expect(first).toContainText('Review unchanged labels on lines 3.');
    const pages = dialog.getByRole('navigation', { name: 'Preview pages' });
    await pages.getByRole('button', { name: 'Last' }).click();
    await expect(pages).toContainText('Page 6 of 6');
    await expect(dialog.getByRole('article')).toHaveCount(1);
    await button('Cancel').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('52 selected', { exact: true })).toBeVisible();
    expect(await read(shared)).toMatchObject({ revision: 0, quotedPersons: ['Me', 'Charlie'] });

    await begin();
    await button('Preview Changes').click();
    await button('Edit Replacement').click();
    await expect(dialog.getByLabel('Find speaker')).toHaveValue('Me');
    await expect(dialog.getByLabel('Replace with')).toHaveValue('Bailey');
    await dialog.getByLabel('Replace with').press('Enter');
    await expect(button('Confirm 51 Changes')).toBeEnabled();
    const late = await add('Me: "Bulk run arrived later"', ['Me']);
    const saving = page.waitForRequest(req => req.url().endsWith('/api/Quotes/selection/speakers') && req.method() === 'PATCH');
    await button('Confirm 51 Changes').click();
    expect(Object.keys((await saving).postDataJSON())).toEqual(['token']);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Updated speakers for 51 quotes.')).toBeVisible();
    await expect(page.getByText('0 selected', { exact: true })).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]page=/);
    await expect(page.getByRole('tabpanel').getByText('Bailey, Charlie', { exact: true }).first()).toBeVisible();
    expect(await read(shared)).toMatchObject({
      revision: 1, quotedPersons: ['Bailey', 'Charlie'], quoteText: 'Bailey: "Bulk run shared"\nCharlie: “Me!”\nMe: unquoted',
    });
    expect(await read(combined)).toMatchObject({ revision: 1, quotedPersons: ['Charlie', 'Bailey'] });
    expect(await read(unmatched)).toMatchObject({ revision: 0, quotedPersons: ['Charlie'] });
    for (const id of [excluded, outside, late]) expect(await read(id)).toMatchObject({ revision: 0 });
  });
});

test('mobile bulk edits reject stale archive selections and can keep dialogue unchanged', async ({ page }) => {
  await withQuotes(page, async ({ add, read, archive }) => {
    const { button, dialog, begin } = controls(page);
    const quoteText = 'Me: “Bulk stored conversation”\nCharlie: "Me?"';
    const first = await add(quoteText, ['Me', 'Charlie']);
    const second = await add('Me: "Bulk stored second"', ['Me']);
    await archive([first, second], true);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/quotes?archived=true&q=Bulk+stored');
    await button('Edit Quotes').click();
    await button('Select All Visible').click();
    await expect(page.getByText('2 selected', { exact: true })).toBeVisible();
    await begin();
    await dialog.getByLabel('Update matching dialogue labels').uncheck();
    await button('Preview Changes').click();
    await expect(dialog.getByRole('status')).toContainText('2 of 2 selected archived quotes will change.');
    await expect(button('Confirm 2 Changes')).toBeInViewport();
    expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await archive([second], false);
    await button('Confirm 2 Changes').click();
    await expect(dialog.getByRole('alert')).toContainText('The selection changed or expired.');
    await expect(button('Confirm 2 Changes')).toHaveCount(0);
    expect(await read(first)).toMatchObject({ revision: 0, archived: true });
    await button('Refresh Quotes').click();
    await expect(page.getByText('0 selected', { exact: true })).toBeVisible();
    await button('Select All Visible').click();
    await expect(page.getByText('1 selected', { exact: true })).toBeVisible();
    await begin();
    await dialog.getByLabel('Update matching dialogue labels').uncheck();
    await button('Preview Changes').click();
    await expect(dialog.locator('blockquote').last()).toHaveText(quoteText);
    await button('Confirm 1 Change').click();
    await expect(page.getByText('Updated speakers for 1 quote.')).toBeVisible();
    expect(await read(first)).toMatchObject({ revision: 1, archived: true, quotedPersons: ['Bailey', 'Charlie'], quoteText });
    expect(await read(second)).toMatchObject({ revision: 0, archived: false, quotedPersons: ['Me'] });
  });
});
