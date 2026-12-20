import { createContext, useContext, useEffect } from 'react';

/** Given to a dialog shown as a page of the Settings window instead of on its own. */
export interface SettingsEmbedding {
  /** The question asked before leaving the page with unsaved changes; null when saved. */
  setUnsaved(question: string | null): void;
}

export const SettingsEmbeddingContext = createContext<SettingsEmbedding | null>(null);

/** Whether the dialog is a page of the Settings window. */
export const useSettingsEmbedding = () => useContext(SettingsEmbeddingContext);

/** Tells the Settings window about a page's unsaved changes (no-op in a dialog of its own). */
export function useUnsavedQuestion(question: string | null) {
  const embedding = useSettingsEmbedding();
  useEffect(() => {
    embedding?.setUnsaved(question);
    return () => embedding?.setUnsaved(null);
  }, [embedding, question]);
}
