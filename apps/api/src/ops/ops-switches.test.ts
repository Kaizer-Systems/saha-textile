import { type NotificationSettingsRepository, NumberingSettingsUnreadableError } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { OpsSwitchesController } from './ops-switches.controller';

/** The order settings with these names unreadable, and the number formats, which read unless `failure` is given. */
const reading = (unreadable: string[], failure?: Error) =>
	[
		{ read: async () => ({ unreadable }) },
		{
			get: async () => {
				if (failure) throw failure;
				return {};
			},
		},
	] as unknown as [
		ConstructorParameters<typeof OpsSwitchesController>[1],
		ConstructorParameters<typeof OpsSwitchesController>[2],
	];

describe('operations address · message switches', () => {
	it('lists each channel × kind with its state and when it changed, nothing else', async () => {
		const listSettings = vi.fn<NotificationSettingsRepository['listSettings']>(async () => [
			{
				id: 'ncs_sms_marketing',
				channel: 'sms',
				category: 'marketing',
				enabled: false,
				planLimit: 100,
				usedThisPeriod: 12,
				warnThresholdPct: 80,
				autoDisableAtLimit: false,
				planPeriod: 'month',
				periodResetAt: null,
				stoppedAtLimitAt: null,
				updatedAt: '2026-12-07T04:00:00.000Z',
			},
			{
				id: 'ncs_email_transactional',
				channel: 'email',
				category: 'transactional',
				enabled: true,
				planLimit: null,
				usedThisPeriod: 0,
				warnThresholdPct: 80,
				autoDisableAtLimit: false,
				planPeriod: 'month',
				periodResetAt: null,
				stoppedAtLimitAt: null,
			},
		]);
		const answer = await new OpsSwitchesController({ listSettings }, ...reading([])).switches();
		expect(answer.switches).toEqual([
			{ channel: 'sms', category: 'marketing', enabled: false, updatedAt: '2026-12-07T04:00:00.000Z' },
			{ channel: 'email', category: 'transactional', enabled: true, updatedAt: null },
		]);
		expect(Date.parse(answer.at)).not.toBeNaN();
		expect(answer.unreadableSettings).toEqual([]);
	});

	it('names the saved order settings and number formats that cannot be read, and hides no other failure', async () => {
		const listSettings = async () => [];
		const unread = new NumberingSettingsUnreadableError('series.receipt.prefix is not text');
		const answer = await new OpsSwitchesController(
			{ listSettings },
			...reading(['paymentLinkDays', 'openOrders'], unread),
		).switches();
		expect(answer.unreadableSettings).toEqual([
			{ setting: 'orders.settings', names: ['paymentLinkDays', 'openOrders'] },
			{ setting: 'orders.numbering', names: [] },
		]);
		await expect(
			new OpsSwitchesController({ listSettings }, ...reading([], new Error('no database'))).switches(),
		).rejects.toThrow('no database');
	});
});
