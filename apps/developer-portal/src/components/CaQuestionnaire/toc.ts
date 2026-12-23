/**
 * The live questionnaire's sections for "On this page". Its cards are drawn by React, so the page's Markdown has no
 * headings for Docusaurus to list; the questionnaire puts its sections here and the two TOC wrappers in
 * src/theme/DocItem/TOC show them in place of the page's own list. Pages without the questionnaire are unchanged.
 */
import { useSyncExternalStore } from 'react';

/** One line of "On this page", as Docusaurus's TOC takes it (`value` is HTML). */
export interface TOCItem {
	readonly value: string;
	readonly id: string;
	readonly level: number;
}

let current: readonly TOCItem[] | null = null;
const listeners = new Set<() => void>();

export function setPageToc(items: readonly TOCItem[] | null): void {
	current = items;
	for (const listener of listeners) listener();
}

export function usePageToc(): readonly TOCItem[] | null {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => current,
		() => null,
	);
}
