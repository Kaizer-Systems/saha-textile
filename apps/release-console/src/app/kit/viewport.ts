import { Injectable, signal } from '@angular/core';

/**
 * Below this width the console is the phone app; the mobile browser shows the app too (Servers Anywhere
 * brief, D3). Tablets held upright get it as well until the tablet split view (D3b) is built: the desktop
 * frames need about 1,024 px.
 */
export const PHONE_QUERY = '(max-width: 1023px)';

/**
 * Whether the window is phone-sized. The shell and every kit piece draw the desktop frames or the
 * phone app frames from it (the two approved carousel briefs): the phone is its own layout, not a
 * squeezed desktop.
 */
@Injectable({ providedIn: 'root' })
export class Viewport {
	readonly phone = signal(false);

	constructor() {
		const query = typeof window.matchMedia === 'function' ? window.matchMedia(PHONE_QUERY) : null;
		if (!query) return;
		this.phone.set(query.matches);
		query.addEventListener('change', (e) => this.phone.set(e.matches));
	}
}
