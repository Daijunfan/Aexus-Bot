import type { LibrarySearchItem } from '../../../shared/library-api';
import { api } from '../api';
import { recordHubHistoryLocation } from '../navigation/hubActivityStore';

export const LIBRARY_TARGET_FOLDER_KEY = 'aexus.libraryTargetFolderId';
export const LIBRARY_TARGET_LABEL_KEY = 'aexus.libraryTargetFolderLabel';
export const LIBRARY_OPEN_FOLDER_EVENT = 'aexus:library-open-folder';
export const LIBRARY_TARGET_HIT_KEY = 'aexus.libraryTargetSearchHit';
export const LIBRARY_OPEN_HIT_EVENT = 'aexus:library-open-hit';

export type LibraryFolderJumpDetail = {
  folderId: string;
  label?: string;
};

/**
 * Navigate from any view directly into a Library search hit (file, Study Library
 * document/set/card, or Cloud Host) whether Library is already mounted or not.
 */
export async function openSearchHitInLibrary(hit: LibrarySearchItem): Promise<void> {
  const hitAny = hit as Record<string, unknown>;
  const docId = typeof hitAny.documentId === 'string' ? hitAny.documentId : undefined;
  const setId = typeof hitAny.studySetId === 'string' ? hitAny.studySetId : undefined;
  const title = typeof hitAny.title === 'string' ? hitAny.title : typeof hitAny.name === 'string' ? hitAny.name : undefined;

  try {
    sessionStorage.setItem(LIBRARY_TARGET_HIT_KEY, JSON.stringify(hit));
  } catch {
    /* ignore storage restrictions */
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<LibrarySearchItem>(LIBRARY_OPEN_HIT_EVENT, { detail: hit }));
  }
  await api.call('view.select', { id: 'library' });

  if (docId || setId) {
    recordHubHistoryLocation({
      kind: 'reader',
      ...(docId ? { documentId: docId } : {}),
      ...(setId ? { studySetId: setId } : {}),
      ...(title ? { title } : {}),
    });
  } else {
    recordHubHistoryLocation({
      kind: 'library',
      section: 'files',
      ...(title ? { title } : {}),
    });
  }
}

export function consumePendingLibrarySearchHit(): LibrarySearchItem | null {
  try {
    const raw = sessionStorage.getItem(LIBRARY_TARGET_HIT_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(LIBRARY_TARGET_HIT_KEY);
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as LibrarySearchItem) : null;
  } catch {
    return null;
  }
}

/**
 * Navigate from any view (e.g. a Channel in Messages) directly into the
 * corresponding folder inside Library (`Chats & Channels -> <Channel Name>`).
 */
export async function openChannelFolderInLibrary(channelId: string, channelName?: string): Promise<void> {
  const folderId = channelId.startsWith('channel:') ? channelId : `channel:${channelId}`;
  try {
    sessionStorage.setItem(LIBRARY_TARGET_FOLDER_KEY, folderId);
    if (channelName) {
      sessionStorage.setItem(LIBRARY_TARGET_LABEL_KEY, channelName);
    } else {
      sessionStorage.removeItem(LIBRARY_TARGET_LABEL_KEY);
    }
  } catch {
    /* ignore storage restrictions */
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<LibraryFolderJumpDetail>(LIBRARY_OPEN_FOLDER_EVENT, {
        detail: { folderId, label: channelName },
      }),
    );
  }
  await api.call('view.open', { kind: 'library', librarySection: 'files' });
  recordHubHistoryLocation({
    kind: 'library',
    section: 'files',
    folderId,
    ...(channelName ? { title: channelName } : {}),
  });
}
