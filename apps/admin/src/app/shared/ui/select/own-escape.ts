import { Select2 } from 'ng-select2-component';

/**
 * Esc shuts an open theme dropdown alone: what it stands in, a pop-up or a menu, hears of the next one.
 *
 * ng-select2 closes its list on Esc and lets the key travel on, so a pop-up around the list closed with it and whatever
 * was typed there was lost. A browser's own list keeps that key, and so does the date box. Both of the library's
 * handlers see it: `openKey` on the closed box's own line, `keyDown` in the list and its search box.
 */
type Handler = (this: Select2, event: KeyboardEvent, create?: boolean) => void;
type Handlers = Record<'keyDown' | 'openKey', Handler>;

/** The handlers as they were, kept so the adjustment is made once however often it is asked for. */
let before: Handlers | null = null;

export function applyOwnEscape(): void {
	const library = Select2.prototype as unknown as Handlers;
	const own = (before ??= { keyDown: library.keyDown, openKey: library.openKey });
	for (const name of ['keyDown', 'openKey'] as const)
		library[name] = function shutsAlone(this: Select2, event: KeyboardEvent, create?: boolean): void {
			const shuts = this.isOpen && event.key === 'Escape';
			own[name].call(this, event, create);
			if (shuts) event.stopPropagation();
		};
}
