/**
 * Compiler-only surface for the two application-local `@core/brand/theme-mode` aliases. Webpack
 * resolves the runtime import to the Storefront or Admin file from the importing component's issuer.
 *
 * Storybook's tsconfig `@core/*` wildcard finds the Storefront file first. Admin code also reads the
 * names only the Admin file has (the dark body class and the stylesheet's link id), so this surface is
 * the Storefront module plus those Admin names.
 */
export * from '../../../../../storefront/src/app/core/brand/theme-mode';
export {
	DARK_CLASS,
	DARK_THEME_LINK_ID,
	THEME_STORAGE_KEY,
	savedThemeMode,
} from '../../../../../admin/src/app/core/brand/theme-mode';
