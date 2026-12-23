import { describe, expect, it, vi } from 'vitest';

import { OpsSwitchesController } from './ops-switches.controller';

describe('operations address · message switches', () => {
	it('lists each channel × kind with its state and when it changed, nothing else', async () => {
		const listSettings = vi.fn(async () => [
			{
				id: 'ncs_sms_marketing',
				channel: 'sms',
				category: 'marketing',
				enabled: false,
				planLimit: 100,
				usedThisPeriod: 12,
				warnThresholdPct: 80,
				autoDisableAtLimit: false,
				periodResetAt: null,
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
				periodResetAt: null,
			},
		]);
		const answer = await new OpsSwitchesController({ listSettings } as never).switches();
		expect(answer.switches).toEqual([
			{ channel: 'sms', category: 'marketing', enabled: false, updatedAt: '2026-12-07T04:00:00.000Z' },
			{ channel: 'email', category: 'transactional', enabled: true, updatedAt: null },
		]);
		expect(Date.parse(answer.at)).not.toBeNaN();
	});
});
