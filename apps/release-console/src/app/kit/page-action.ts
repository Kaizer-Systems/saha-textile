import { DestroyRef, Injectable, effect, inject, signal } from '@angular/core';

import type { KitButton } from './blocks';

/**
 * The actions of the open screen, drawn at the right of its title (the approved frames' "Create a
 * server"): the main one as the kit's gradient button, the rest plain. The screen page provides
 * it; the screen sets it.
 */
/** Which item a screen is about (a droplet, a run, a month): its label, the chosen value and the choices. */
export interface KitChoice {
	label: string;
	value: string | null;
	options: { value: string; label: string }[];
	set(value: string): void;
}

@Injectable()
export class PageAction {
	readonly actions = signal<KitButton[]>([]);
	/** The item choice, drawn as the top bar's pick in the title row and opened as the palette. */
	readonly pick = signal<KitChoice | null>(null);
	/** A short line by the title, such as when the screen last read its source (round 1's "read 2 Dec, 22:08"). */
	readonly note = signal('');
}

/** Puts a screen's actions in its title row while the screen is open. */
export function usePageActions(compute: () => KitButton[]): void {
	const page = inject(PageAction, { optional: true });
	if (!page) return;
	effect(() => page.actions.set(compute()));
	inject(DestroyRef).onDestroy(() => page.actions.set([]));
}

/** Puts a short line by the screen's title (the kit's `.ph .sub`) while the screen is open. */
export function usePageNote(compute: () => string): void {
	const page = inject(PageAction, { optional: true });
	if (!page) return;
	effect(() => page.note.set(compute()));
	inject(DestroyRef).onDestroy(() => page.note.set(''));
}

/** Puts the screen's item choice by its title while the screen is open. */
export function usePagePick(compute: () => KitChoice | null): void {
	const page = inject(PageAction, { optional: true });
	if (!page) return;
	effect(() => page.pick.set(compute()));
	inject(DestroyRef).onDestroy(() => page.pick.set(null));
}
