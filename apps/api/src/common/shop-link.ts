/**
 * The whole address of a shop page in a language, for a button in a message: this deployment's own shop address
 * (`SHOP_ORIGIN`), the language, then the page's path, so `/product/red-saree` in Bengali opens
 * `https://sahatextile.com/bn/product/red-saree`. An email's button opens its link exactly as sent (the templates never
 * put an address in front of it), and an email sent from staging opens staging, as the order and account links do.
 *
 * `path` is a shop path starting with `/`. A computer without `SHOP_ORIGIN` keeps the path alone, as the order links do;
 * a server always has it, set by Compose.
 */
export function shopLink(shopOrigin: string | null | undefined, locale: string, path: string): string {
	return `${shopOrigin?.replace(/\/$/, '') ?? ''}/${locale}${path}`;
}
