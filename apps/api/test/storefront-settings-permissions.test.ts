import { describe, expect, it } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { AdminStorefrontSettingsController } from '../src/catalog/admin-search-terms.controller';
import { AdminContentController } from '../src/media/admin-content.controller';

const asks = (handler: object): unknown => Reflect.getMetadata(PERMISSIONS_KEY, handler);

/** Store Front › Storefront settings is one page with one Save: all three of its tabs ask for the page's own permissions. */
describe('what the tabs of Storefront settings ask for', () => {
	const settings = AdminStorefrontSettingsController.prototype;
	const content = AdminContentController.prototype;

	it('reads Search, YouTube and Sharing with the permission that opens the page', () => {
		expect([settings.search, content.settings, content.status, settings.sharing].map(asks)).toEqual(
			Array.from({ length: 4 }, () => ['theme_option.index']),
		);
	});

	it('saves the three, and refreshes the videos, with the permission that shows Save', () => {
		expect([settings.saveSearch, content.updateSettings, content.refresh, settings.saveSharing].map(asks)).toEqual(
			Array.from({ length: 4 }, () => ['theme_option.edit']),
		);
	});
});
