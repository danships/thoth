'use client';

import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Container,
  Group,
  Loader,
  Menu,
  Modal,
  Stack,
  Tabs,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Activity, useCallback, useEffect, useRef, useState } from 'react';
import { useDisclosure } from '@mantine/hooks';
import { mutate as mutateGlobal } from 'swr';
import { usePageDetails } from '@/lib/hooks/api/use-page-details';
import { api } from '@/lib/api/client';
import { PageFieldsEditor } from '@/components/organisms/page-fields-editor';
import { IconDots, IconLock, IconPlus } from '@tabler/icons-react';
import { ViewCreator } from '@/components/organisms/view-creator';
import { DataViewRender } from '@/components/organisms/data-view-render';
import { ViewTabActionsMenu } from '@/components/molecules/view-tab-actions-menu';
import { GetDataViewsResponse } from '@/types/api';
import { useUpdatePage } from '@/lib/hooks/api/use-update-page';
import { useSetPageContent } from '@/lib/hooks/api/use-set-page-content';
import { useNotification } from '@/lib/hooks/use-notification';
import { usePageBreadcrumbs } from '@/lib/hooks/api/use-page-breadcrumbs';
import { useRegisterPageAccess } from '@/lib/hooks/api/use-register-page-access';
import { useToggleFavorite } from '@/lib/hooks/api/use-toggle-page-favorite';
import { PageBreadcrumb } from '@/components/molecules/page-breadcrumb';
import { PageCoverEditor } from '@/components/molecules/page-cover-editor';
import { PageEmojiPicker } from '@/components/molecules/page-emoji-picker';
import { PageDetailMenu } from '@/components/organisms/page-detail-menu';
import { PageHistoryDrawer } from '@/components/organisms/page-history-drawer';
import { PageDetailEditor, type PageDetailEditorHandle } from '@/components/organisms/page-detail-editor';
import { PageSubpagesList } from '@/components/organisms/page-subpages-list';
import { GET_PAGES_ENDPOINT, SUBPAGES_TAB_VALUE } from '@/types/api';
import { useCurrentWorkspace } from '@/lib/store/workspace-context';
import { revalidateWorkspacePageData } from '@/lib/swr/revalidate-workspace-page-data';
import { useDocumentTitle } from '@/lib/hooks/use-document-title';
import { useFavicon } from '@/lib/hooks/use-favicon';
import { extractPageId } from '@/lib/utils/page-url';
import styles from './page.module.css';

// Labels the currently selected tab for the document title (THOTH-046): the two built-in tabs
// ("Contents" and "Sub Pages") get a fixed label, anything else is a named
// `DataView` id looked up in the page's view list.
function getSelectedViewLabel(selectedView: string, views: GetDataViewsResponse | undefined): string | undefined {
  if (selectedView === 'contents') {
    return 'Contents';
  }
  if (selectedView === SUBPAGES_TAB_VALUE) {
    return 'Sub Pages';
  }
  return views?.find((view) => view.id === selectedView)?.name;
}

export default function PageDetailsPage() {
  const parameters = useParams();
  // The `[id]` route segment may be a bare page id (legacy links, or any id that never got a
  // slug prefix) or a `{titleSlug}-{id}` combo (THOTH-067) — every lookup/mutation below needs
  // the real underlying id, never the cosmetic slug prefix.
  const pageId = extractPageId(`${parameters['id']}`);

  const router = useRouter();
  const pathname = usePathname();
  const searchParameters = useSearchParams();
  const requestedView = searchParameters.get('v');
  const entryUrl = `${pathname}?${searchParameters}`;

  const { data: pageDetails, isLoading, error, mutate } = usePageDetails(pageId);
  const { data: breadcrumbs, isLoading: isLoadingBreadcrumbs } = usePageBreadcrumbs(pageId);

  const hasSubpages = pageDetails?.hasChildren ?? false;
  const detailsReady = !isLoading && !error && pageDetails?.page.id === pageId;

  // Capture the default on the first successful render of this entry. Saves and SWR
  // revalidation must leave a bare-URL Contents selection in place until navigation.
  const [entry, setEntry] = useState<{ url: string; defaultView: string | null }>({
    url: entryUrl,
    defaultView: null,
  });
  let defaultView = entry.url === entryUrl ? entry.defaultView : null;
  if (defaultView === null && !requestedView && detailsReady) {
    defaultView =
      hasSubpages && !pageDetails.content?.trim()
        ? SUBPAGES_TAB_VALUE
        : (pageDetails.views?.[0]?.id ?? requestedView ?? 'contents');
  }
  if (entry.url !== entryUrl || entry.defaultView !== defaultView) {
    setEntry({ url: entryUrl, defaultView });
  }

  const selectedView = requestedView || defaultView || (requestedView ?? 'contents');
  const staleSubpages = detailsReady && selectedView === SUBPAGES_TAB_VALUE && !hasSubpages;
  const resolvedView = staleSubpages ? 'contents' : selectedView;
  const replacementView =
    staleSubpages || (detailsReady && !requestedView && resolvedView && resolvedView !== 'contents')
      ? resolvedView
      : null;

  // The selected view (if any) is appended to the page name in the document title (THOTH-046)
  // — "Contents" and "Sub Pages" are the two built-in tabs, everything else is a named
  // `DataView`. Falls back to a stable "Page" title while `pageDetails` (and thus the view
  // list) hasn't loaded yet, or failed to load, so a stale title from a previous page never
  // lingers.
  const selectedViewLabel = getSelectedViewLabel(resolvedView, pageDetails?.views);
  useDocumentTitle(
    detailsReady && pageDetails.page.name
      ? [pageDetails.page.name, selectedViewLabel].filter(Boolean).join(' - ')
      : 'Page'
  );

  // Reflects the open page's emoji as the browser tab favicon (THOTH-068), restoring the
  // site's default favicon once this page is left or its emoji is cleared.
  useFavicon(pageDetails?.page.emoji);

  const [showCreateViewForm, setShowCreateViewForm] = useState(false);
  const [historyDrawerOpened, { open: openHistoryDrawer, close: closeHistoryDrawer }] = useDisclosure(false);
  const [duplicatingViewId, setDuplicatingViewId] = useState<string | null>(null);
  // Whether the tab list is currently overflowing its container — drives the visibility of the
  // compact overflow menu next to "Add View" (there's no built-in Mantine `Tabs` overflow
  // affordance, and the list otherwise just scrolls horizontally with no visible indicator).
  const [tabsOverflowing, setTabsOverflowing] = useState(false);
  const titleReference = useRef<HTMLHeadingElement>(null);
  const editorReference = useRef<PageDetailEditorHandle>(null);
  const tabsListReference = useRef<HTMLDivElement>(null);

  const { showError, showSuccess } = useNotification();
  const { updatePage } = useUpdatePage({ mutatePageDetails: mutate });
  const { setPageContent } = useSetPageContent({ mutatePageDetails: mutate });
  const { registerAccess } = useRegisterPageAccess();
  const { toggleFavorite, inProgress: isTogglingFavorite } = useToggleFavorite({ mutatePageDetails: mutate });
  const { id: workspaceId, slug: workspaceSlug } = useCurrentWorkspace();

  // Explicitly register that this page was opened, once per navigation (guarded on `pageId`
  // alone so it doesn't re-fire on every re-render). Kept fully separate from `usePageDetails`
  // and any GET call so background prefetches/hover-preloads never silently reorder the
  // sidebar's root list.
  useEffect(() => {
    void (async () => {
      await registerAccess(pageId);
      // Best-effort: nudge the sidebar's Recent list to revalidate promptly so it reorders
      // without waiting for SWR's default focus/mount revalidation. Never blocks navigation.
      void mutateGlobal(`${GET_PAGES_ENDPOINT}?recent=true&workspaceId=${workspaceId}`);
    })();
  }, [pageId, registerAccess, workspaceId]);

  useEffect(() => {
    if (replacementView !== null) {
      router.replace(`?v=${replacementView}`);
    }
  }, [entryUrl, replacementView, router]);

  // Sync the contentEditable title when pageDetails changes (e.g., after update)
  useEffect(() => {
    if (titleReference.current && pageDetails?.page.name && document.activeElement !== titleReference.current) {
      titleReference.current.textContent = pageDetails.page.name;
    }
  }, [pageDetails?.page.name]);

  // Tracks whether the tab list is wider than its visible container so the overflow menu can
  // be shown/hidden accordingly. Re-measured via `ResizeObserver` (rather than only on mount) so
  // it stays correct as views are added, duplicated, or deleted, and on viewport resize.
  useEffect(() => {
    const element = tabsListReference.current;
    if (!element) {
      return;
    }

    const updateOverflow = () => {
      setTabsOverflowing(element.scrollWidth > element.clientWidth + 1);
    };

    updateOverflow();
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(element);
    return () => observer.disconnect();
  }, [pageDetails?.views, hasSubpages, resolvedView]);

  const updateContent = useCallback(
    async (content: string) => {
      if (!pageId) {
        return;
      }

      try {
        await setPageContent(pageId, content);
      } catch {
        showError('Failed to update page content');
      }
    },
    [pageId, setPageContent, showError]
  );

  // Imports a Markdown file's contents into the editor (see the "Import from Markdown" menu
  // action) and persists the normalised result through the same content-save flow as regular
  // edits. Throws if the editor hasn't mounted yet so the caller's error handling (and toast)
  // reflects the failed import instead of a false success.
  const handleImportMarkdown = useCallback(
    async (markdown: string) => {
      if (!editorReference.current || !pageId) {
        throw new Error('Editor is not ready to import markdown');
      }

      const normalizedMarkdown = await editorReference.current.replaceWithMarkdown(markdown);
      await setPageContent(pageId, normalizedMarkdown);
    },
    [pageId, setPageContent]
  );

  const doViewCreated = useCallback(
    async (view: GetDataViewsResponse[number]) => {
      setShowCreateViewForm(false);
      mutate();

      router.replace(`?v=${view.id}`);
    },
    [mutate, router]
  );

  const handleDuplicateView = useCallback(
    async (view: GetDataViewsResponse[number]) => {
      // Guard against a rapid double-click firing a second request while the first is still
      // in flight — the `ActionIcon`'s `loading` state is only a visual cue, not a hard block.
      if (duplicatingViewId) {
        return;
      }

      setDuplicatingViewId(view.id);
      try {
        const duplicated = await api.views.duplicate(view.id, { pageId });
        await mutate();
        router.replace(`?v=${duplicated.data.data.id}`);
      } catch {
        showError(`Failed to duplicate "${view.name}"`);
      } finally {
        setDuplicatingViewId(null);
      }
    },
    [pageId, mutate, router, showError, duplicatingViewId]
  );

  const handleTitleBlur = useCallback(
    async (event: React.FocusEvent<HTMLHeadingElement>) => {
      if (!pageDetails || !pageId) {
        return;
      }

      const newName = event.currentTarget.textContent?.trim() ?? '';
      const originalName = pageDetails.page.name;

      // Only update if the name actually changed
      if (newName === originalName || newName === '') {
        // Restore original name if empty
        if (newName === '' && titleReference.current) {
          titleReference.current.textContent = originalName;
        }
        return;
      }

      try {
        await updatePage(pageId, { name: newName });
      } catch {
        // Restore original name on error
        if (titleReference.current) {
          titleReference.current.textContent = originalName;
        }
        showError('Failed to update page name');
      }
    },
    [pageDetails, pageId, updatePage, showError]
  );

  const handleTitleKeyDown = useCallback((event: React.KeyboardEvent<HTMLHeadingElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      // Enter alone: confirm the value (blur the element)
      event.preventDefault();
      event.currentTarget.blur();
    }
  }, []);

  const handleToggleFavorite = useCallback(async () => {
    if (!pageDetails || !pageId) {
      return;
    }

    try {
      await toggleFavorite(pageId, !pageDetails.starred);
    } catch {
      showError('Failed to update favorite status');
    }
  }, [pageDetails, pageId, toggleFavorite, showError]);

  // A page only owns its own privacy state when it isn't a cascaded descendant of a different
  // ancestor's private root (`privateRootId` unset, or pointing at itself). An inherited-private
  // descendant remains reachable by direct URL/breadcrumb/Favorites, but the server rejects
  // clearing `isPrivate` on it directly (THOTH-077) — the caller must un-mark the actual root
  // instead, so the toggle is disabled for it rather than firing a request doomed to fail.
  const ownsPrivacyState = !pageDetails?.page.privateRootId || pageDetails.page.privateRootId === pageId;

  const handleTogglePrivate = useCallback(async () => {
    if (!pageDetails || !pageId || !ownsPrivacyState) {
      return;
    }

    try {
      await updatePage(pageId, { isPrivate: !pageDetails.page.isPrivate });
    } catch {
      showError('Failed to update page privacy');
    }
  }, [pageDetails, pageId, ownsPrivacyState, updatePage, showError]);

  const handleMoveToTrash = useCallback(async () => {
    try {
      await api.pages.remove(pageId);
      await revalidateWorkspacePageData(workspaceId, pageDetails?.page.parentId ?? undefined);
      router.push(`/${workspaceSlug}/pages`);
    } catch {
      throw new Error('Failed to move page to Trash');
    }
  }, [pageId, pageDetails, router, workspaceId, workspaceSlug]);

  if (isLoading) {
    return (
      <Container size="md" py={{ base: 'sm', sm: 'xl' }} px={{ base: 'sm', sm: 'md' }}>
        <Loader />
      </Container>
    );
  }

  if (error) {
    return (
      <Container size="md" py={{ base: 'sm', sm: 'xl' }} px={{ base: 'sm', sm: 'md' }}>
        <Alert color="red" title="Error">
          {error instanceof Error ? error.message : String(error)}
        </Alert>
      </Container>
    );
  }

  if (!pageDetails) {
    return (
      <Container size="md" py={{ base: 'sm', sm: 'xl' }} px={{ base: 'sm', sm: 'md' }}>
        <Text>Page not found.</Text>
      </Container>
    );
  }

  return (
    <>
      <Container size="md" py={{ base: 'sm', sm: 'xl' }} px={{ base: 'sm', sm: 'md' }}>
        <Stack gap="lg">
          {!isLoadingBreadcrumbs && breadcrumbs && breadcrumbs.length > 1 && <PageBreadcrumb pages={breadcrumbs} />}
          <PageCoverEditor pageId={pageId} cover={pageDetails.page.cover} updatePage={updatePage} />
          <Group gap="sm">
            <PageEmojiPicker pageId={pageId} emoji={pageDetails.page.emoji} updatePage={updatePage} />
            <Title
              ref={titleReference}
              order={1}
              contentEditable
              suppressContentEditableWarning
              onBlur={handleTitleBlur}
              onKeyDown={handleTitleKeyDown}
              className={styles['editableTitle'] ?? ''}
            >
              {pageDetails?.page.name ?? <Loader />}
            </Title>
            {pageDetails.page.isPrivate && (
              <Tooltip label="Private — hidden from Recent and Search">
                <IconLock size={18} color="var(--mantine-color-dimmed)" aria-label="Private page" />
              </Tooltip>
            )}
          </Group>
          <Group justify="flex-end">
            <PageDetailMenu
              pageId={pageId}
              hasContent={Boolean(pageDetails.content)}
              starred={pageDetails.starred}
              isPrivate={pageDetails.page.isPrivate}
              ownsPrivacyState={ownsPrivacyState}
              isTogglingFavorite={isTogglingFavorite}
              onToggleFavorite={handleToggleFavorite}
              onTogglePrivate={handleTogglePrivate}
              onImportMarkdown={handleImportMarkdown}
              onAddChildPage={() => router.push(`/${workspaceSlug}/pages/${pageId}/create`)}
              onMoveToTrash={handleMoveToTrash}
              onViewHistory={openHistoryDrawer}
              page={pageDetails.page}
              onMoveCopyCompleted={(result, action) => {
                void mutate();
                mutateGlobal(
                  (key) =>
                    typeof key === 'string' &&
                    (key.includes('/pages/tree') ||
                      key.includes('/breadcrumbs') ||
                      key.includes('recent=true') ||
                      (key.includes('/pages?') && (key.includes('dataSourceId=') || key.includes('viewId='))))
                );
                showSuccess(`${action === 'copy' ? 'Copied' : 'Moved'} "${result.name}"`);
              }}
            />
          </Group>
          {pageDetails.columns && pageDetails.columns.length > 0 && (
            <PageFieldsEditor
              pageId={pageId}
              dataSourceId={pageDetails.page.parentId}
              columns={pageDetails.columns}
              values={pageDetails.values}
              mutatePageDetails={mutate}
            />
          )}
          <Box className={styles['tabsWrapper'] ?? ''}>
            <Tabs
              value={resolvedView}
              // Keep the editor ref available to the page menu's Markdown import on any tab.
              keepMountedMode="display-none"
              onChange={(value) => router.replace(`?v=${value}`)}
              className={styles['tabs'] ?? ''}
            >
              {/* The "Add View" button lives alongside the Tabs.List (rather than in its own
                  row at the top of the page, next to the title/breadcrumb) so it's visually
                  and contextually tied to the views it manages. `wrap="wrap"` lets the button
                  drop to its own line below the tab list on narrow viewports instead of
                  squeezing/overlapping the tabs or shrinking them to fit beside it. */}
              <Group justify="space-between" align="center" wrap="wrap" gap="xs" className={styles['tabsHeader'] ?? ''}>
                <Tabs.List ref={tabsListReference} className={styles['tabsList'] ?? ''}>
                  {pageDetails.views?.map((view) => (
                    // Rendered as a Box wrapping the tab and (when selected) its actions menu as
                    // siblings, rather than nesting the menu's button inside `Tabs.Tab`'s
                    // `rightSection` — `Tabs.Tab` itself renders a `<button>`, and nesting another
                    // interactive control inside it is invalid HTML that assistive technology can
                    // misannounce or omit (see ViewTabActionsMenu).
                    <Box key={view.id} style={{ display: 'inline-flex', alignItems: 'center' }}>
                      <Tabs.Tab value={view.id}>{view.name}</Tabs.Tab>
                      {resolvedView === view.id && (
                        <ViewTabActionsMenu
                          viewName={view.name}
                          duplicating={duplicatingViewId === view.id}
                          onDuplicate={() => handleDuplicateView(view)}
                        />
                      )}
                    </Box>
                  ))}
                  {hasSubpages && <Tabs.Tab value={SUBPAGES_TAB_VALUE}>Sub Pages</Tabs.Tab>}
                  <Tabs.Tab value="contents">Contents</Tabs.Tab>
                </Tabs.List>
                <Group gap={4} wrap="nowrap">
                  {tabsOverflowing && pageDetails.views && pageDetails.views.length > 0 && (
                    <Menu shadow="md" width={220} position="bottom-end">
                      <Menu.Target>
                        <ActionIcon variant="default" size="lg" aria-label="More views">
                          <IconDots size={16} />
                        </ActionIcon>
                      </Menu.Target>
                      <Menu.Dropdown>
                        {pageDetails.views.map((view) => (
                          <Menu.Item key={view.id} onClick={() => router.replace(`?v=${view.id}`)}>
                            {view.name}
                          </Menu.Item>
                        ))}
                      </Menu.Dropdown>
                    </Menu>
                  )}
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => setShowCreateViewForm(true)}
                    leftSection={<IconPlus />}
                  >
                    Add View
                  </Button>
                </Group>
              </Group>
              <Tabs.Panel value="contents" className={styles['tabsPanel'] ?? ''}>
                <PageDetailEditor
                  ref={editorReference}
                  key={pageId}
                  initialContent={pageDetails.content ?? ''}
                  onUpdate={updateContent}
                  pageId={pageId}
                  workspaceId={workspaceId}
                />
              </Tabs.Panel>

              {hasSubpages && (
                <Tabs.Panel value={SUBPAGES_TAB_VALUE} className={styles['tabsPanel'] ?? ''}>
                  <Activity mode={resolvedView === SUBPAGES_TAB_VALUE ? 'visible' : 'hidden'}>
                    <PageSubpagesList pageId={pageId} />
                  </Activity>
                </Tabs.Panel>
              )}

              {pageDetails.views?.map((view) => (
                <Tabs.Panel key={view.id} value={view.id} className={styles['tabsPanel'] ?? ''}>
                  <Activity mode={resolvedView === view.id ? 'visible' : 'hidden'}>
                    <DataViewRender view={view} onViewChange={() => mutate()} />
                  </Activity>
                </Tabs.Panel>
              ))}
            </Tabs>
          </Box>
        </Stack>
      </Container>
      {showCreateViewForm && (
        <Modal
          opened
          onClose={() => setShowCreateViewForm(false)}
          title="Create View"
          centered
          size="lg"
          closeButtonProps={{ 'aria-label': 'Close' }}
        >
          <ViewCreator pageId={pageId} onCreated={doViewCreated} />
        </Modal>
      )}
      <PageHistoryDrawer
        pageId={pageId}
        opened={historyDrawerOpened}
        onClose={closeHistoryDrawer}
        mutatePageDetails={mutate}
      />
    </>
  );
}
