import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, inject, signal } from '@angular/core';

/** Below desktop width (Bootstrap's `xl`), where a list draws each of its rows as a card. */
export const NARROW_SCREEN_QUERY = '(max-width: 1199.98px)';

/**
 * Whether the screen is a tablet or a phone. The shared list (`app-table`) then draws cards instead of a table that
 * scrolls sideways. Follows the screen as it turns or the window is resized. Off on the server.
 */
@Injectable({ providedIn: 'root' })
export class NarrowScreen {
	private readonly matches = signal(false);
	readonly is = this.matches.asReadonly();

	constructor() {
		const view = inject(DOCUMENT).defaultView;
		if (!isPlatformBrowser(inject(PLATFORM_ID)) || typeof view?.matchMedia !== 'function') return;
		const query = view.matchMedia(NARROW_SCREEN_QUERY);
		this.matches.set(query.matches);
		query.addEventListener('change', (event) => this.matches.set(event.matches));
	}
}
