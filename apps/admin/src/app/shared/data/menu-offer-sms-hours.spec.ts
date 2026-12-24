import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { searchEntries } from '@core/admin-search/admin-search';

import { menu } from './menu';

describe('the Offer SMS hours menu entry', () => {
	it('comes right after Notification settings, for someone who may read Settings', () => {
		const settings = menu.find((item) => item.children?.some((one) => one.path === '/setting/notifications'));
		const paths = settings?.children?.map((one) => one.path) ?? [];
		const at = paths.indexOf('/setting/offer-sms-hours');
		expect(paths[at - 1]).toBe('/setting/notifications');
		expect(settings?.children?.[at]).toEqual({
			parent_id: 19,
			title: 'sms_hours_menu',
			path: '/setting/offer-sms-hours',
			type: 'link',
			level: 2,
			permission: ['setting.index'],
		});
	});

	it('is named and described in the search box, in both languages', () => {
		const entry = searchEntries(menu).find((one) => one.path === '/setting/offer-sms-hours');
		for (const code of ['en', 'bn']) {
			const words = JSON.parse(
				readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${code}.json`), 'utf8'),
			) as Record<string, string>;
			expect(words[entry?.titleKey ?? ''], code).toBeTruthy();
			expect(words[`search_hint_${entry?.id}`], code).toBeTruthy();
		}
	});
});
