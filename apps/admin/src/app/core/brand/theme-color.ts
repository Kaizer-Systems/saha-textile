import { deepShade } from './theme-shades';

/**
 * The admin's theme colour (Brand Kit › Admin theme colour, owner 2026-11-10). Every theme style
 * reads the CSS variable `--theme-color`; this sets it. The last colour is kept in this browser
 * so the next start paints in it at once instead of flashing the default green.
 */
const STORAGE_KEY = 'st_admin_theme_color';
const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * Sets the colour and, in the same step, `--theme-deep`: its shade that carries white words at every strength (the
 * toasts' fill, BD-TOAST; `theme-shades.ts`). The shade is worked out here each time, never stored, so it always
 * follows the colour. Until the first call the stylesheet's own fallback applies (`utils/_admin-colours.scss`).
 */
function setThemeColor(page: Document, color: string): void {
	page.documentElement.style.setProperty('--theme-color', color);
	page.documentElement.style.setProperty('--theme-deep', deepShade(color));
}

export function applyThemeColor(page: Document, color: string | null | undefined): void {
	if (!color || !HEX.test(color)) return;
	setThemeColor(page, color);
	try {
		page.defaultView?.localStorage.setItem(STORAGE_KEY, color);
	} catch {
		// Private windows may refuse storage; the colour still applies for this visit.
	}
}

/** Before the app draws: the colour this browser last saw, if any. */
export function restoreThemeColor(page: Document): void {
	let saved: string | null = null;
	try {
		saved = page.defaultView?.localStorage.getItem(STORAGE_KEY) ?? null;
	} catch {
		return;
	}
	if (saved && HEX.test(saved)) setThemeColor(page, saved);
}
