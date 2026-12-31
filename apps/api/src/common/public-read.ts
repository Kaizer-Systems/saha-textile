const PUBLIC_READ = /^\/(catalog|storefront\/(banners|youtube|languages))(\/|\?|$)/;
const LIMITED = /^\/catalog\/search(\/|\?|$)/;
/**
 * Read by the shop's page server for every page it draws, the same for every visitor: the Brand Kit and the currencies.
 * All pages come from that server's one address: counted, the pages of a busy minute were drawn without the shop's name
 * and logo. These exact addresses only; what lies under or beside them stays counted.
 */
const READ_FOR_EVERY_PAGE = /^\/(storefront\/brand|currency)(\?|$)/;

/** A cacheable storefront read that the shared per-address limit must not count. */
export function isPublicRead(method: string, url: string): boolean {
	return (
		(method === 'GET' || method === 'HEAD') &&
		(READ_FOR_EVERY_PAGE.test(url) || (PUBLIC_READ.test(url) && !LIMITED.test(url)))
	);
}
