import { describe, expect, it } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AdminStorefrontSettingsController } from '../src/catalog/admin-search-terms.controller';
import { AdminContentController } from '../src/media/admin-content.controller';

const asks = (handler: object): unknown => Reflect.getMetadata(PERMISSIONS_KEY, handler);

/** Store Front › Storefront settings is one page with one Save: it and its YouTube tab's own requests ask for the page's permissions. */
describe('what Storefront settings asks for', () => {
	const settings = AdminStorefrontSettingsController.prototype;
	const content = AdminContentController.prototype;

	it('reads its tabs, and when the videos came in, with the permission that opens the page', () => {
		expect([settings.view, content.status].map(asks)).toEqual([['theme_option.index'], ['theme_option.index']]);
	});

	it('saves its tabs, and refreshes the videos, with the permission that shows Save', () => {
		expect([settings.save, content.refresh].map(asks)).toEqual([['theme_option.edit'], ['theme_option.edit']]);
	});
});
