import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { LOADER_SIZES, REDUCED_MOTION, loaderArt } from '@core/brand/loader-art';
import { ThemeModeStore } from '@core/brand/theme-mode';
import { injectBrandQuery, type LoaderScreen } from '@data-access/queries/brand.queries';

/**
 * The shop's loader. On a screen the Brand Kit can dress (loader brief version 3, approved 1 Dec 2026) it plays the
 * active loader chosen for that screen, else the default one, as a picture: the dark file in dark mode. With none
 * uploaded it keeps its small spinner. The files are uploaded content, never part of the code.
 *
 * Shoppers whose device asks for less motion see the Brand Kit's still seal in its place (8A, owner 2 Dec 2026),
 * picked by the browser itself, as the header picks its seal, so a server-drawn loader is right before the page wakes.
 */
@Component({
	selector: 'app-loader',
	templateUrl: './loader.html',
	styleUrls: ['./loader.scss'],
	imports: [TranslocoModule],
})
export class Loader {
	private readonly theme = inject(ThemeModeStore);
	private readonly brand = injectBrandQuery();

	readonly loaderClass = input<string>('loader-wrapper');
	/** The screen it covers; none: always the spinner. */
	readonly screen = input<LoaderScreen | null>(null);
	/** Off: with no Brand Kit loader for the screen, nothing shows (the cart box only holds its space). */
	readonly spinner = input(true);

	/** The Brand Kit file for this screen and colour mode, or null for the spinner. */
	readonly art = computed<string | null>(() => {
		const screen = this.screen();
		if (!screen) return null;
		return loaderArt(this.brand.data()?.loaders ?? [], screen, this.theme.dark());
	});

	/** The still seal for less motion: the dark seal in dark mode where there is one. None: the loader file for all. */
	readonly still = computed(() => {
		const brand = this.brand.data();
		return this.theme.pick(brand?.seal, brand?.sealDark);
	});
	readonly reducedMotion = REDUCED_MOTION;
	readonly sizes = LOADER_SIZES;
}
