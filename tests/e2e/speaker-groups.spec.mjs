import { expect, test } from '@playwright/test';
import { answerConfirmation, restrictNetwork, signIn } from './support.mjs';

test('manage speaker groups and filter by group or individual without changing attribution', async ({ page }) => {
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const route = '/api/Quotes/speakers';
  const ids = [];
  const button = name => page.getByRole('button', { name, exact: true });
  const panel = page.getByRole('tabpanel');
  const dialog = page.getByRole('dialog');
  const search = dialog.getByRole('searchbox', { name: 'Search Speakers' });
  const save = async name => {
    await dialog.getByLabel('Group Name').fill(name);
    await button('Save Group').click();
    await expect(dialog.getByText('Saved ' + name + '.')).toBeVisible();
    await expect(button('Create Group')).toBeEnabled();
  };
  try {
    for (const quotedPersons of [['Prof Green', 'Prof Blue', 'Pat'], ['Prof Blue']]) {
      const response = await page.request.post('/api/Quotes', { headers, data: {
        quotedPersons, quoteText: 'Seminar fixture ' + ids.length, channelName: 'meeting', submitter: 'Clerk',
      } });
      await expect(response).toBeOK();
      ids.push((await response.json()).id);
    }
    await page.goto('/quotes?q=Seminar+fixture');
    await button('Edit Quotes').click();
    await button('Manage Speaker Groups').click();
    await button('Create Group').click();
    await expect(dialog.getByLabel('Group Name')).toBeFocused();
    await search.fill('green');
    await dialog.getByRole('checkbox', { name: /Prof Green/ }).check();
    await search.fill('blue');
    await dialog.getByRole('checkbox', { name: /Prof Blue/ }).check();
    await expect(dialog.getByText('2 selected')).toBeVisible();
    await save('Professors');
    await expect(dialog.getByText('2 speakers · 2 quotes')).toBeVisible();
    await dialog.screenshot({ path: '/artifacts/speaker-groups.png' });
    await button('Create Group').click();
    await dialog.getByLabel('Group Name').fill('professors');
    await expect(button('Save Group')).toBeDisabled();
    await expect(dialog.getByRole('checkbox', { name: /Prof Green/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    await button('Close').click();
    await expect(panel.locator('article')).toHaveCount(3);
    await expect(panel.getByText('Prof Green, Prof Blue, Pat', { exact: true })).toHaveCount(2);
    await button('Done Editing').click();
    await panel.screenshot({ path: '/artifacts/grouped-quote-cards.png' });
    await button('Professors').click();
    await expect(panel.locator('article')).toHaveCount(1);
    await button('Professors').click();
    await button('All Quotees').click();
    const option = name => page.getByRole('menuitemcheckbox', { name, exact: true });
    await option('Professors').click();
    await expect(page).toHaveURL(/speakerGroups=[a-f0-9]{24}/);
    await expect(panel.locator('article')).toHaveCount(2);
    await option('Professors').click();
    await option('Prof Green').click();
    await expect(panel.locator('article')).toHaveCount(1);
    await expect(button('Professors')).toBeVisible();
    await option('Prof Green').click();
    await option('Professors').click();
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(panel.getByRole('cell', { name: 'Prof Green, Prof Blue, Pat' })).toBeVisible();
    await panel.getByRole('link', { name: 'Permalink' }).first().click();
    await expect(panel.getByRole('heading', { name: /Prof Blue/ })).toBeVisible();
    await expect(button('Professors')).toHaveCount(0);
    await page.goBack();
    await expect(button('Professors')).toBeVisible();
    await page.setViewportSize({ width: 360, height: 720 });
    await button('Edit Quotes').click();
    await button('Manage Speaker Groups').click();
    await button('Edit Professors').click();
    await expect(dialog.getByRole('checkbox', { name: /Prof Green/ })).toBeChecked();
    await dialog.screenshot({ path: '/artifacts/edit-speaker-group-mobile.png' });
    await dialog.getByRole('checkbox', { name: /Prof Blue/ }).uncheck();
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await save('Faculty');
    await expect(dialog.getByText('1 speaker · 1 quote')).toBeVisible();
    await button('Close').click();
    await expect(button('Faculty')).toBeVisible();
    await expect(page).toHaveURL(/speakerGroups=/);
    await expect(panel.locator('tbody tr')).toHaveCount(1);
    await button('Manage Speaker Groups').click();
    await button('Delete Faculty').click();
    await answerConfirmation(page, 'Yes', /Delete “Faculty”/);
    await expect(dialog.getByText('Deleted Faculty.')).toBeVisible();
    await button('Close').click();
    await expect(page).not.toHaveURL(/speakerGroups=/);
    await expect(button('Prof Blue')).toBeVisible();
    await expect(button('Prof Green')).toBeVisible();
  } finally {
    const directory = await (await page.request.get(route)).json();
    const group = directory.groups.find(g => g.members.includes('Prof Green'));
    if (group) await page.request.delete(route + '/groups/' + group.id + '?revision=' + directory.revision, { headers });
    for (const id of ids) await page.request.delete('/api/Quotes/' + id, { headers });
  }
});
