import { describe, expect, it } from 'vitest';

import { menu } from './menu';

/** Business Insights in the menu (brief "The screen"): under Dashboard, and its settings under Settings. */

describe('the Insights menu entries', () => {
	it('puts Insights right under Dashboard, with all eight tabs as pages, for those with insights.index', () => {
		expect(menu[1]?.title).toBe('ins_menu');
		expect(menu[1]?.acl_permission).toEqual(['insights.index']);
		expect(menu[1]?.children?.map((child) => child.path)).toEqual([
			'/insights/overview',
			'/insights/sales',
			'/insights/products',
			'/insights/customers',
			'/insights/money',
			'/insights/deep',
			'/insights/boards',
			'/insights/reports',
		]);
		expect(menu[1]?.children?.every((child) => child.permission?.join() === 'insights.index')).toBe(true);
	});

	it('opens Settings › Insights for those who manage Insights', () => {
		const settings = menu.find((item) => item.id === 19);
		expect(settings?.children?.find((child) => child.path === '/setting/insights')).toMatchObject({
			title: 'ins_settings_menu',
			permission: ['insights.manage'],
		});
	});
});
