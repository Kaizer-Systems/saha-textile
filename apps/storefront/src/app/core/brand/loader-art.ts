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

/**
 * A device set to reduce motion (iPhone Reduce Motion, Android Remove animations, and so on). Chrome never passes it
 * into a picture's own animation, so the loader's picture offers the Brand Kit's still seal under this query instead
 * (page-change brief question 8, 8A, owner 2 Dec 2026).
 */
export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** The loader's drawn width (`.brand-loader`), from which the browser picks the still seal's size. */
export const LOADER_SIZES = '180px';
