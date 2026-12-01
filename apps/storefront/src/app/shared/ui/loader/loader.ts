import { Component, computed, inject, input } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { ThemeModeStore } from '@core/brand/theme-mode';
import { injectBrandQuery, type LoaderScreen } from '@data-access/queries/brand.queries';

/**
 * The shop's loader. On a screen the Brand Kit can dress (loader brief version 3, approved 1 Dec 2026) it plays the
 * active loader chosen for that screen, else the default one, as a picture: the dark file in dark mode. With none
 * uploaded it keeps its small spinner. The files are uploaded content, never part of the code.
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
		const loaders = this.brand.data()?.loaders ?? [];
		const chosen =
			loaders.find((loader) => loader.screens.includes(screen)) ?? loaders.find((loader) => loader.isDefault);
		if (!chosen) return null;
		return this.theme.dark() ? chosen.dark : chosen.light;
	});
}
