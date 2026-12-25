import { OrderSettings } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	OrderSettingsUnreadableError,
	orderSettingToShow,
	orderSettingsInUse,
	readOrderSettings,
} from '../src/orders/order-settings-read';

/** A saved order setting that cannot be read is named and refused when used; it is never the starting value instead. */

const starting = OrderSettings.parse({});
/** The owner sells to business accounts only on the owner's word, and keeps a link for ten days. */
const owners = { ...starting, businessAccounts: false, paymentLinkDays: 10, revision: 6 };

describe('reading the saved order settings', () => {
	it.each([[null], [undefined]])('nothing saved yet (%s) is the starting values', (saved) => {
		expect(readOrderSettings(saved)).toEqual({ settings: starting, unreadable: [], reason: '' });
	});

	it('reads what the owner saved, and a setting added since at its starting value', () => {
		const { importDutyNotice: _added, ...before } = owners;
		expect(readOrderSettings(before)).toEqual({ settings: owners, unreadable: [], reason: '' });
	});

	it('names each setting that cannot be read, says why without the saved value, and keeps the others', () => {
		const read = readOrderSettings({
			...owners,
			adminPaymentMethods: { upi: true },
			manualPaymentCurrency: 'dollars-only',
		});
		expect(read.unreadable).toEqual(['adminPaymentMethods', 'manualPaymentCurrency']);
		expect(read.settings).toEqual(owners);
		expect(read.reason).toContain('adminPaymentMethods.paymentLink');
		expect(read.reason).toContain('manualPaymentCurrency');
		expect(read.reason).not.toContain('dollars-only');
	});

	it.each([['on'], [[]], [7], [''], [false]])('leaves every setting unread when the record is %j', (saved) => {
		const read = readOrderSettings(saved);
		expect(read.unreadable).toEqual(Object.keys(OrderSettings.shape));
		expect(read.settings).toEqual(starting);
		expect(read.reason).toMatch(/\w/);
	});
});

describe('using them', () => {
	it('is the settings themselves when every one reads', () => {
		expect(orderSettingsInUse(readOrderSettings(owners))).toEqual(owners);
	});

	it('refuses a setting that cannot be read when it is used, by name, and lets the others be used', () => {
		const settings = orderSettingsInUse(readOrderSettings({ ...owners, paymentLinkDays: 'ten' }));
		expect(settings.businessAccounts).toBe(false);
		expect(() => settings.paymentLinkDays).toThrow(OrderSettingsUnreadableError);
		expect(() => settings.paymentLinkDays).toThrow(
			/^The order setting paymentLinkDays cannot be read: paymentLinkDays /,
		);
		// A copy of the whole is a use of every one of them.
		expect(() => ({ ...settings })).toThrow(OrderSettingsUnreadableError);
	});

	it('leaves out of a page a setting it only shows, and hides no other failure', () => {
		const settings = orderSettingsInUse(readOrderSettings({ ...owners, openOrders: 'yes' }));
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
