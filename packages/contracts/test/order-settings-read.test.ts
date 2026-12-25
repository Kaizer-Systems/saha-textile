import { describe, expect, it } from 'vitest';

import { OrderSettings, readOrderSettings } from '../src/order-settings';

/** A saved order setting that cannot be read is named, and the others stay as the owner saved them. */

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
