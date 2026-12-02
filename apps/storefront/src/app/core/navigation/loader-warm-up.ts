import { DOCUMENT, isPlatformBrowser } from '@angular/common';
import { inject, Injectable, PLATFORM_ID } from '@angular/core';

import { LOADER_SIZES, REDUCED_MOTION, loaderArt } from '@core/brand/loader-art';
import { ThemeModeStore } from '@core/brand/theme-mode';
import { injectBrandQuery, type LoaderScreen } from '@data-access/queries/brand.queries';

/** What counts as the shopper's first touch. A scroll does not: a page test may scroll, and must download nothing. */
const FIRST_TOUCH = ['pointerdown', 'touchstart', 'keydown', 'wheel'] as const;
/** The covers that must play the moment they show. */
const WARM_SCREENS: readonly LoaderScreen[] = ['page_change', 'currency_change'];

/**
 * Fetches the page-change and currency loaders' files quietly after the shopper's first touch (page-change brief
 * rev 3 §4, owner 2 Dec 2026), so the first slow tap shows its loader at once instead of waiting about a second for
 * the file on a very slow line. Never on load: the first page, and every page test, downloads none of it.
 *
 * A plain fetch into the browser's cache, never a picture: Chrome runs one animation clock per loaded picture, so a
 * picture loaded early would make the cover join its round part-way (seen 2 Dec: the seal first, then the pleats).
 * On a device set to reduce motion it is the still seal instead (8A).
 */
@Injectable({ providedIn: 'root' })
export class LoaderWarmUp {
	private readonly page = inject(DOCUMENT);
	private readonly isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
	private readonly theme = inject(ThemeModeStore);
	private readonly brand = injectBrandQuery();
	private armed = false;

	/** Once, from the layout. */
	arm(): void {
		if (!this.isBrowser || this.armed) return;
		this.armed = true;
		const warm = () => {
			for (const type of FIRST_TOUCH) this.page.removeEventListener(type, warm);
			const brand = this.brand.data();
			// Less motion asked for (8A): the covers show the still seal, so that is what is fetched, at the size the
			// loader's picture will pick. A still picture has no clock, so loading it as a picture is safe.
			const still = this.page.defaultView?.matchMedia?.(REDUCED_MOTION).matches
				? this.theme.pick(brand?.seal, brand?.sealDark)
				: null;
			if (still) {
				const picture = this.page.createElement('img');
				picture.fetchPriority = 'low';
				picture.sizes = LOADER_SIZES;
				picture.srcset = still.srcset;
				return;
			}
			const loaders = brand?.loaders ?? [];
			const dark = this.theme.dark();
			const files = new Set(WARM_SCREENS.map((screen) => loaderArt(loaders, screen, dark)));
			for (const url of files) {
				if (!url) continue;
				// As a picture asks for it (no-cors, with credentials), so the picture finds it in the cache.
				void this.page.defaultView
					?.fetch(url, { mode: 'no-cors', credentials: 'include', priority: 'low' })
					.catch(() => undefined);
			}
		};
		for (const type of FIRST_TOUCH) this.page.addEventListener(type, warm, { passive: true });
	}
}
