import { describe, expect, it } from 'vitest';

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
});
