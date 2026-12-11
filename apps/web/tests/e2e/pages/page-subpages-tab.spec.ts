import { test, expect } from '../fixtures/test';
import { SEED } from '../constants';
import { dragHandleOnto } from '../utils/drag-and-drop';

const pagePath = (id: string) => `/${SEED.workspace.slug}/pages/${id}`;

test('a parent with Markdown opens on Contents and still lists its children', async ({ page, request }) => {
  const parentName = 'E2E Markdown Parent';
  const childName = 'E2E Markdown Parent Child';
  // The shared root can acquire saved views from other specs. Nest a dedicated parent to keep
  // this test's default independent of those views and avoid changing the root-page recency list.
  const parentResponse = await request.post('/api/v1/pages', {
    data: { name: parentName, parentId: SEED.pages.root.id },
  });
  await expect(parentResponse).toBeOK();
  const { data: parent } = await parentResponse.json();

  try {
    const contentResponse = await request.post(`/api/v1/pages/${parent.id}/content`, {
      data: { content: '# Markdown parent content' },
    });
    await expect(contentResponse).toBeOK();
    const childResponse = await request.post('/api/v1/pages', {
      data: { name: childName, parentId: parent.id },
    });
    await expect(childResponse).toBeOK();

    const path = pagePath(parent.id);
    await page.goto(path);
    await expect(page.getByRole('tab', { name: 'Contents', selected: true })).toBeVisible();
    await expect(page).toHaveURL(path);
    await expect(page).toHaveTitle(`${parentName} - Contents :: Thoth`);
    const subPagesTab = page.getByRole('tab', { name: 'Sub Pages' });
    await expect(subPagesTab).toBeVisible();

    await subPagesTab.click();
    await expect(
      page.getByRole('tabpanel', { name: 'Sub Pages' }).getByRole('link', { name: childName })
    ).toBeVisible();
  } finally {
    await expect(await request.delete(`/api/v1/pages/${parent.id}`)).toBeOK();
  }
});

test('child and parent links select their entry defaults across cached navigation and history', async ({ page }) => {
  const host = SEED.pages.childOverflowHost;
  const child = host.children.at(0)!;
  await page.goto(pagePath(host.id));
  const childLink = page.getByRole('tabpanel', { name: 'Sub Pages' }).getByRole('link', { name: child.name });
  const childPath = (await childLink.getAttribute('href'))!;
  await childLink.click();

  await expect(page).toHaveURL(childPath);
  await expect(page.getByRole('tab', { name: 'Contents', selected: true })).toBeVisible();
  await expect(page).toHaveTitle(`${child.name} - Contents :: Thoth`);

  await page.goBack();
  await expect(page).toHaveURL(`${pagePath(host.id)}?v=subpages`);
  await expect(childLink).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(childPath);
  await expect(page.getByRole('tab', { name: 'Contents', selected: true })).toBeVisible();

  const parentLink = page.getByLabel('Breadcrumb').getByRole('link', { name: host.name });
  const parentPath = (await parentLink.getAttribute('href'))!;
  await parentLink.click();
  await expect(page).toHaveURL(`${parentPath}?v=subpages`);
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
  await expect(page).toHaveTitle(`${host.name} - Sub Pages :: Thoth`);
});

test('leaf page does not show a Sub Pages tab', async ({ page }) => {
  await page.goto(`/${SEED.workspace.slug}/pages/${SEED.pages.child.id}?v=subpages`);
  await expect(page).toHaveURL(
    new RegExp(String.raw`/${SEED.workspace.slug}/pages/${SEED.pages.child.id}\?v=contents$`)
  );
  await expect(page.getByRole('heading', { name: SEED.pages.child.name })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Sub Pages' })).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Contents', selected: true })).toBeVisible();
  await expect(page).toHaveTitle(`${SEED.pages.child.name} - Contents :: Thoth`);
});

test('an empty parent defaults to Sub Pages and keeps an explicit Contents choice on reload', async ({ page }) => {
  const host = SEED.pages.childOverflowHost;
  const path = pagePath(host.id);
  await page.goto(path);
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
  const panel = page.getByRole('tabpanel', { name: 'Sub Pages' });
  await expect(panel.getByRole('link', { name: host.children.at(0)!.name })).toBeVisible();
  await expect(panel.getByRole('link', { name: host.children.at(-1)!.name })).toBeVisible();
  await expect(page).toHaveURL(`${path}?v=subpages`);
  await expect(page).toHaveTitle(`${host.name} - Sub Pages :: Thoth`);

  await page.getByRole('tab', { name: 'Contents' }).click();
  await expect(page).toHaveURL(`${path}?v=contents`);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Contents', selected: true })).toBeVisible();
  await expect(page).toHaveURL(`${path}?v=contents`);
  await expect(page).toHaveTitle(`${host.name} - Contents :: Thoth`);

  const barePageLink = page.getByRole('navigation').getByRole('link', { name: host.name }).first();
  await expect(barePageLink).toHaveAttribute('href', path);
  await barePageLink.click();
  await expect(page).toHaveURL(`${path}?v=subpages`);
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
});

test('a page with saved views retains its first-view default, including for a blank v', async ({ page }) => {
  const host = SEED.pages.dataSourceHost;
  const path = pagePath(host.id);
  for (const query of ['', '?v=']) {
    await page.goto(`${path}${query}`);
    await expect(page.getByRole('tab', { name: SEED.dataView.name, selected: true })).toBeVisible();
    await expect(page).toHaveURL(`${path}?v=${SEED.dataView.id}`);
    await expect(page).toHaveTitle(`${host.name} - ${SEED.dataView.name} :: Thoth`);
  }

  await page.goto(`${path}?v=subpages`);
  await expect(page.getByRole('tab', { name: 'Contents', selected: true })).toBeVisible();
  await expect(page).toHaveURL(`${path}?v=contents`);
});

test('whitespace Markdown with children takes precedence over a saved view unless it is linked explicitly', async ({
  page,
}) => {
  const host = SEED.pages.dataSourceHost;
  const path = pagePath(host.id);
  await page.route(`**/api/v1/pages/${host.id}?includeContent=true&**`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, data: { ...body.data, content: ' \n\t ', hasChildren: true } } });
  });

  await page.goto(path);
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
  await expect(page).toHaveURL(`${path}?v=subpages`);
  await expect(page).toHaveTitle(`${host.name} - Sub Pages :: Thoth`);

  const viewPath = `${path}?v=${SEED.dataView.id}`;
  await page.goto(viewPath);
  await expect(page.getByRole('tab', { name: SEED.dataView.name, selected: true })).toBeVisible();
  await expect(page).toHaveURL(viewPath);
  await expect(page).toHaveTitle(`${host.name} - ${SEED.dataView.name} :: Thoth`);
});

test('waits for the page details and shows a separate loader for its children', async ({ page }) => {
  const host = SEED.pages.childOverflowHost;
  const path = pagePath(host.id);
  const detailsRequested = Promise.withResolvers<void>();
  const releaseDetails = Promise.withResolvers<void>();
  const releaseChildren = Promise.withResolvers<void>();
  await page.route(`**/api/v1/pages/${host.id}?includeContent=true&**`, async (route) => {
    detailsRequested.resolve();
    await releaseDetails.promise;
    await route.continue();
  });
  await page.route(`**/api/v1/pages?parentId=${host.id}`, async (route) => {
    await releaseChildren.promise;
    await route.continue();
  });

  try {
    await page.goto(path);
    await detailsRequested.promise;
    await expect(page).toHaveURL(path);
    await expect(page.getByRole('tablist')).toHaveCount(0);
    releaseDetails.resolve();

    await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
    await expect(page).toHaveURL(`${path}?v=subpages`);
    const panel = page.getByRole('tabpanel', { name: 'Sub Pages' });
    await expect(panel.locator('.mantine-Loader-root')).toBeVisible();
    releaseChildren.resolve();
    await expect(panel.getByRole('link', { name: host.children.at(0)!.name })).toBeVisible();
  } finally {
    releaseDetails.resolve();
    releaseChildren.resolve();
  }
});

test('imports from Sub Pages and stays on bare Contents when an edit clears a parent', async ({ page, request }) => {
  const hostName = 'E2E Default Tab Editor Parent';
  const parentResponse = await request.post('/api/v1/pages', {
    data: { name: hostName, emoji: null, parentId: SEED.pages.root.id, workspaceId: SEED.workspace.id },
  });
  expect(parentResponse.ok()).toBeTruthy();
  const { data: parent } = await parentResponse.json();
  const childResponse = await request.post('/api/v1/pages', {
    data: { name: 'E2E Default Tab Editor Child', emoji: null, parentId: parent.id, workspaceId: SEED.workspace.id },
  });
  expect(childResponse.ok()).toBeTruthy();

  const path = pagePath(parent.id);
  const slugPath = pagePath(`e2e-default-tab-editor-parent-${parent.id}`);
  await page.goto(slugPath);
  await expect(page).toHaveURL(`${slugPath}?v=subpages`);
  await page.getByRole('button', { name: 'Page menu' }).click();
  const fileChooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: 'Import from Markdown' }).click();
  const fileChooser = await fileChooserPromise;
  await fileChooser.setFiles({
    name: 'default-tab.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('Imported from Sub Pages'),
  });
  await expect(page.getByText('Imported markdown file')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();

  await page.goto(path);
  const contents = page.getByRole('tab', { name: 'Contents', selected: true });
  await expect(contents).toBeVisible();
  const editor = page.locator('.bn-editor [contenteditable="true"], .bn-editor[contenteditable="true"]').first();
  await expect(editor).toContainText('Imported from Sub Pages');
  const savedContent = page.waitForResponse(
    (response) => response.url().endsWith(`/pages/${parent.id}/content`) && response.request().method() === 'POST'
  );
  await editor.press('ControlOrMeta+a');
  await editor.press('Backspace');
  const response = await savedContent;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().content).toBe('');
  await response.finished();
  await expect(contents).toBeVisible();
  await expect(page).toHaveURL(path);

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
  await expect(page).toHaveURL(`${path}?v=subpages`);
});

// THOTH-036: drag-and-drop reordering of the child list in the Sub Pages tab. Uses two children
// further down `childOverflowHost`'s list (not the first two, which `pages-tree-reorder.spec.ts`
// already reorders) so the two specs' mutations don't race on the same pair.
test('dragging a sub page reorders the Sub Pages list and persists across reload', async ({ page }) => {
  const first = SEED.pages.childOverflowHost.children.at(2)!;
  const second = SEED.pages.childOverflowHost.children.at(3)!;

  await page.goto(`${pagePath(SEED.pages.childOverflowHost.id)}?v=subpages`);

  const firstHandle = page.getByTestId(`subpage-drag-handle-${first.id}`);
  const secondHandle = page.getByTestId(`subpage-drag-handle-${second.id}`);
  await expect(firstHandle).toBeVisible();
  await expect(secondHandle).toBeVisible();

  const reorderResponse = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/v1/pages/${second.id}/reorder`) && response.request().method() === 'POST'
  );
  await dragHandleOnto(page, secondHandle, firstHandle);
  await reorderResponse;

  await expect(async () => {
    const firstBox = await page.getByRole('link', { name: new RegExp(first.name) }).boundingBox();
    const secondBox = await page.getByRole('link', { name: new RegExp(second.name) }).boundingBox();
    expect(firstBox).toBeTruthy();
    expect(secondBox).toBeTruthy();
    expect(secondBox!.y).toBeLessThan(firstBox!.y);
  }).toPass({ timeout: 10_000 });

  await page.reload();
  await expect(page.getByRole('tab', { name: 'Sub Pages', selected: true })).toBeVisible();
  const firstBoxAfterReload = await page.getByRole('link', { name: new RegExp(first.name) }).boundingBox();
  const secondBoxAfterReload = await page.getByRole('link', { name: new RegExp(second.name) }).boundingBox();
  expect(secondBoxAfterReload!.y).toBeLessThan(firstBoxAfterReload!.y);
});

test('page menu can create a child page and navigates to it', async ({ page }) => {
  await page.goto(`/${SEED.workspace.slug}/pages/${SEED.pages.child.id}`);
  await page.getByRole('button', { name: 'Page menu' }).click();
  await page.getByRole('menuitem', { name: 'Add Child Page' }).click();

  await expect(page).toHaveURL(new RegExp(`/${SEED.workspace.slug}/pages/${SEED.pages.child.id}/create$`));
  await expect(page.getByRole('heading', { name: 'Create New Page' })).toBeVisible();

  const uniqueName = `E2E Child Of Leaf ${Date.now()}`;
  await page.getByLabel('Page Name').fill(uniqueName);
  await page.getByRole('button', { name: 'Create Page' }).click();

  await expect(page.getByRole('heading', { name: uniqueName })).toBeVisible();
});
