import { DestroyRef, Injectable, type TemplateRef, effect, inject, signal } from '@angular/core';

/** A screen's own list for the tablet split view: its title, and its rows drawn by the screen. */
export interface TabletPart {
	title: string;
	rows: TemplateRef<unknown>;
}

/**
 * The tablet split view's list (Servers Anywhere brief D3b: "a list on the left and detail on the right, like Mail").
 * The shell lists the open tab's screens there; a screen with a list of its own puts it there instead while it is
 * open, as Fleet does with a server's containers (the D3b frame). The shell provides it; the screen sets it.
 */
@Injectable()
export class TabletList {
	readonly part = signal<TabletPart | null>(null);
}

/** Puts the screen's own list in the tablet's left column while the screen is open (and `compute` gives one). */
export function useTabletList(compute: () => TabletPart | null): void {
	const list = inject(TabletList, { optional: true });
	if (!list) return;
	effect(() => list.part.set(compute()));
	inject(DestroyRef).onDestroy(() => list.part.set(null));
}
