import { isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID } from '@angular/core';
import {
	NavigationCancel,
	NavigationEnd,
	NavigationError,
	NavigationSkipped,
	NavigationStart,
	Router,
} from '@angular/router';

import { DelayedCover } from './delayed-cover';

/**
 * The Brand Kit's loader over the page when a tap inside the shop waits for the next page (page-change brief rev 3,
 * approved 2 Dec 2026): only after half a second, so fast lines never see it, and gone as soon as the new page is
 * there (its grey shapes take over). Never on the page the server drew, and never on the server: Google, crawlers and
 * page tests open each address on its own and only ever get the full page.
 */
@Injectable({ providedIn: 'root' })
export class PageChangeCover {
	private readonly router = inject(Router);
	private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
	private watching = false;

	readonly cover = new DelayedCover();

	/** Once, from the layout. Covers only page changes after the first page has fully arrived. */
	watch(): void {
		if (!this.isBrowser || this.watching) return;
		this.watching = true;
		// The first page's own navigation, and any redirect while it settles, is the server's page: never covered.
		let arrived = this.router.navigated;
		this.router.events.subscribe((event) => {
			if (event instanceof NavigationStart) {
				if (arrived) this.cover.begin();
				return;
			}
			if (event instanceof NavigationEnd) arrived = true;
			if (
				event instanceof NavigationEnd ||
				event instanceof NavigationCancel ||
				event instanceof NavigationError ||
				event instanceof NavigationSkipped
			) {
				this.cover.end();
			}
		});
	}
}
