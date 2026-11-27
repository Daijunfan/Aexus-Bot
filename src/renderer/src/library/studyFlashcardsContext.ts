import { createContext, useContext } from 'react';

const FLASHCARDS_OPT_IN_KEY = 'aexus.study.flashcardsOptIn.v1';

export const StudyFlashcardsContext = createContext<boolean>(false);

export function useStudyFlashcardsEnabled(): boolean {
  return useContext(StudyFlashcardsContext);
}

export function loadStudySetFlashcardsEnabled(studySetId?: string | null): boolean {
  if (!studySetId) return false;
  try {
    const raw = localStorage.getItem(FLASHCARDS_OPT_IN_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return parsed?.[studySetId] === true;
  } catch {
    return false;
  }
}

export function saveStudySetFlashcardsEnabled(studySetId: string, enabled: boolean): void {
  if (!studySetId) return;
  try {
    const raw = localStorage.getItem(FLASHCARDS_OPT_IN_KEY);
    const parsed: Record<string, boolean> = raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    if (enabled) parsed[studySetId] = true;
    else delete parsed[studySetId];
    localStorage.setItem(FLASHCARDS_OPT_IN_KEY, JSON.stringify(parsed));
  } catch {
    /* ignore storage errors */
  }
}
