/**
 * The fonts every PDF of the API is drawn with. The server that draws them has none of a laptop's fonts, so a page that
 * doesn't carry these prints Bengali and ₹ as blanks. Every print takes its files, its `@font-face` rules and its
 * family from here; `test/prints-have-their-fonts.test.ts` reads each print's characters back against the fonts.
 */

/** The font files, under `apps/api/assets/documents`. */
export const DOCUMENT_FONT_FILES = [
	'fonts/public-sans-normal-100-900-latin.woff2',
	'fonts/public-sans-normal-100-900-latin-ext.woff2',
	'fonts/noto-sans-bengali-normal-400-600-bengali.woff2',
] as const;

/** Their rules, for a page's own style. */
export const DOCUMENT_FONT_FACES = `@font-face{font-family:'Public Sans';src:url('fonts/public-sans-normal-100-900-latin.woff2') format('woff2');font-weight:100 900}
@font-face{font-family:'Public Sans';src:url('fonts/public-sans-normal-100-900-latin-ext.woff2') format('woff2');font-weight:100 900}
@font-face{font-family:'Noto Sans Bengali';src:url('fonts/noto-sans-bengali-normal-400-600-bengali.woff2') format('woff2');font-weight:400 600}`;

/** The family a page names: Latin and ₹ in Public Sans, Bengali in Noto Sans Bengali. */
export const DOCUMENT_FONT = "'Public Sans','Noto Sans Bengali',system-ui,sans-serif";
