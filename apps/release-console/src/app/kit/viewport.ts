import { Injectable, signal } from '@angular/core';

/**
 * Below this width the console draws the phone app's pieces (Servers Anywhere brief, D3): the phone app itself, and
 * the tablet split view's detail; the desktop frames need about 1,024 px.
 */
export const PHONE_QUERY = '(max-width: 1023px)';
/**
 * Below this width the console is the phone app. From 768 px to 1,023 px it is the tablet split view (brief D3b): a
 * list on the left and the detail on the right, like Mail, on an iPad or an Android tablet, and in any window that size.
 */
export const NARROW_QUERY = '(max-width: 767px)';

/**
 * Whether the window is phone-sized. The shell and every kit piece draw the desktop frames or the phone app frames
 * from it (the two approved carousel briefs): the phone is its own layout, not a squeezed desktop. `tablet` says the
 * shell is the tablet split view, whose detail draws the phone's pieces, as wide as the split leaves.
 */
@Injectable({ providedIn: 'root' })
export class Viewport {
	readonly phone = signal(false);
	readonly tablet = signal(false);

	constructor() {
		if (typeof window.matchMedia !== 'function') return;
		const phone = window.matchMedia(PHONE_QUERY);
		const narrow = window.matchMedia(NARROW_QUERY);
		let isPhone = phone.matches;
		let isNarrow = narrow.matches;
		const show = () => {
			this.phone.set(isPhone);
			this.tablet.set(isPhone && !isNarrow);
		};
		show();
		phone.addEventListener('change', (e) => {
			isPhone = e.matches;
			show();
		});
		narrow.addEventListener('change', (e) => {
			isNarrow = e.matches;
			show();
		});
	}
}
