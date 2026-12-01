import type { LoaderScreen, StorefrontLoader } from '@data-access/queries/brand.queries';

/**
 * The Brand Kit file a screen plays (loader brief version 3, owner 1 Dec 2026): the active loader chosen for that
 * screen, else the default one; the dark file in dark mode. None: null, and the screen keeps its spinner.
 */
export function loaderArt(loaders: readonly StorefrontLoader[], screen: LoaderScreen, dark: boolean): string | null {
	const chosen =
		loaders.find((loader) => loader.screens.includes(screen)) ?? loaders.find((loader) => loader.isDefault);
	if (!chosen) return null;
	return dark ? chosen.dark : chosen.light;
}
