/** A country's name in the page's language, as every country list shows it. */
export const countryName = (code: string, lang: string): string =>
	// Both languages are built into every browser, and the default fallback ('code') never answers undefined.
	new Intl.DisplayNames([lang], { type: 'region' }).of(code) as string;
