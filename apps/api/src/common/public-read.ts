import { pageTypeRules } from '@saha-textile/core-domain';

const PUBLIC_READ = /^\/(catalog|storefront\/(banners|youtube|languages))(\/|\?|$)/;
const LIMITED = /^\/catalog\/search(\/|\?|$)/;
/**
 * Read by the shop's page server for the pages it draws, the same for every visitor: the Brand Kit and the currencies
 * for every page, and a page's live layout for each page type there is. All pages come from that server's one address:
 * counted, the pages of a busy minute were drawn without the shop's name and logo, and Home without what was built for
 * it. These exact addresses only; what lies under or beside them, a draft's preview among it, stays counted.
 */
const READ_FOR_EVERY_PAGE = /^\/(storefront\/brand|currency)(\?|$)/;
const LIVE_LAYOUT = /^\/storefront\/pages\/([^/?]+)\/layout(\?|$)/;

const isLiveLayout = (url: string): boolean => {
	const type = LIVE_LAYOUT.exec(url)?.[1];
	return type !== undefined && pageTypeRules(type) !== null;
};

/** A cacheable storefront read that the shared per-address limit must not count. */
export function isPublicRead(method: string, url: string): boolean {
	return (
		(method === 'GET' || method === 'HEAD') &&
		(READ_FOR_EVERY_PAGE.test(url) || isLiveLayout(url) || (PUBLIC_READ.test(url) && !LIMITED.test(url)))
	);
}
