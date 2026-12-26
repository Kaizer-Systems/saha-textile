import type { OrderSettings } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	OrderSettingsUnreadableError,
	orderSettingToShow,
	orderSettingsInUse,
} from '../src/orders/order-settings-in-use';

/** A saved order setting that cannot be read is refused when it is used; it is never the starting value instead. */

/** What the owner saved, as far as these cases look: no business accounts, and a payment link kept for ten days. */
const owners = {
	businessAccounts: false,
	paymentLinkDays: 10,
	openOrders: { enabled: true, remindAfterDays: 3 },
} as OrderSettings;

describe('the order settings in use', () => {
	it('is the settings themselves when every one reads', () => {
		expect(orderSettingsInUse({ settings: owners, unreadable: [], reason: '' })).toEqual(owners);
	});

	it('refuses a setting that cannot be read when it is used, by name, and lets the others be used', () => {
		const settings = orderSettingsInUse({
			settings: owners,
			unreadable: ['paymentLinkDays'],
			reason: 'paymentLinkDays is not a number',
		});
		expect(settings.businessAccounts).toBe(false);
		expect(() => settings.paymentLinkDays).toThrow(OrderSettingsUnreadableError);
		expect(() => settings.paymentLinkDays).toThrow(
			/^The order setting paymentLinkDays cannot be read: paymentLinkDays is not a number$/,
		);
		// A copy of the whole is a use of every one of them.
		expect(() => ({ ...settings })).toThrow(OrderSettingsUnreadableError);
	});

	it('leaves out of a page a setting it only shows, and hides no other failure', () => {
		const settings = orderSettingsInUse({ settings: owners, unreadable: ['openOrders'], reason: 'openOrders' });
		expect(orderSettingToShow(settings, 'openOrders')).toBeNull();
		expect(orderSettingToShow(settings, 'paymentLinkDays')).toBe(10);
		const broken = Object.defineProperty({ ...owners }, 'openOrders', {
			get: () => {
				throw new TypeError('something else');
			},
		});
		expect(() => orderSettingToShow(broken, 'openOrders')).toThrow(TypeError);
	});
});
