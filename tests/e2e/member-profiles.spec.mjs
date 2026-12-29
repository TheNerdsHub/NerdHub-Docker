import { test, expect } from '@playwright/test';
import { app, restrictNetwork, signIn } from './support.mjs';

async function signedIn(browser, role) {
  const context = await browser.newContext({ baseURL: app, ignoreHTTPSErrors: true, viewport: { width: 375, height: 740 } });
  await restrictNetwork(context);
  const page = await context.newPage();
  const token = await signIn(page, role);
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Edit Profile' })).toBeVisible();
  return { context, page, token };
}

test('members can preview, find, and withdraw a shared handle', async ({ browser }) => {
  const { context, page, token } = await signedIn(browser, 'member');
  const { context: second, page: viewer } = await signedIn(browser, 'admin');
  const profile = async () => (await page.request.get('/api/profile')).json();
  const original = await profile();
  const edit = page.getByRole('button', { name: 'Edit Profile' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const steam = page.getByRole('group', { name: 'Steam' });
  const preview = page.getByRole('region', { name: 'Member Preview' });
  const directory = viewer.getByRole('dialog', { name: 'Find Members' });
  try {
    await edit.click();
    await page.getByLabel('Display Name').fill('Shared fixture');
    await steam.getByLabel('Username').fill('Shared handle');
    await steam.getByLabel('Profile URL').fill('https://example.org/share');
    await page.getByRole('group', { name: 'Discord' }).getByLabel('Username').fill('Secret handle');
    const share = steam.getByRole('checkbox', { name: 'Share with signed-in members' });
    await expect(share).not.toBeChecked();
    await expect(preview).toContainText('stay out of member search');
    await share.check();
    await expect(preview).toContainText('Shared fixture');
    await expect(preview).toContainText('Shared handle');
    await expect(preview).not.toContainText('Secret handle');
    await save.click();
    await expect(edit).toBeVisible();

    await viewer.getByRole('button', { name: 'Find Members' }).click();
    await expect(directory).toBeVisible();
    await directory.getByRole('searchbox').fill('SHARED FIXTURE');
    const search = directory.getByRole('button', { name: 'Search' });
    await search.click();
    await directory.getByText('Shared fixture', { exact: true }).click();
    await expect(directory.getByText('Shared handle')).toBeVisible();
    await expect(directory.getByRole('button', { name: 'Copy Steam Handle' })).toBeVisible();
    await expect(directory.getByRole('link', { name: 'Open Steam Profile' })).toHaveAttribute('href', 'https://example.org/share');
    await expect(directory).not.toContainText(/Secret handle|member@example.test|fixture-member/);
    expect(await directory.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);

    await edit.click();
    await expect(share).toBeChecked();
    await page.getByRole('button', { name: 'Make All Private' }).click();
    await save.click();
    await expect(edit).toBeVisible();
    await search.click();
    await expect(directory.getByText('No shared profiles found.')).toBeVisible();
    await directory.getByRole('button', { name: 'Close' }).click();
    await expect(viewer.getByRole('button', { name: 'Find Members' })).toBeFocused();
  } finally {
    const restored = await page.request.put('/api/profile', {
      headers: { 'X-CSRF-TOKEN': token },
      data: { revision: (await profile()).revision, displayName: original.displayName, platforms: original.platforms },
    });
    await context.close();
    await second.close();
    expect(restored.ok()).toBe(true);
  }
});
