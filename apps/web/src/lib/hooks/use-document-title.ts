'use client';

import { useLayoutEffect } from 'react';

/**
 * Sets `document.title` for client components, which (unlike server components/layouts) can't
 * export a static `metadata` object for Next.js to pick up. Always suffixed with " :: Thoth"
 * (THOTH-046) to match the `%s :: Thoth` template applied to server-rendered `metadata.title`
 * values in the root layout (`src/app/layout.tsx`).
 *
 * Pass `undefined` while the real title isn't known yet (e.g. still loading) to leave the
 * previous/default title in place rather than flashing an empty one.
 */
export function useDocumentTitle(title: string | undefined): void {
  useLayoutEffect(() => {
    if (!title) {
      return;
    }

    const formattedTitle = `${title} :: Thoth`;
    const syncTitle = () => {
      if (document.title !== formattedTitle) {
        document.title = formattedTitle;
      }
    };

    // Next.js can stream route metadata after the client title is set, including when a
    // query-only replacement leaves the resolved title unchanged.
    syncTitle();
    const observer = new MutationObserver(syncTitle);
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [title]);
}
