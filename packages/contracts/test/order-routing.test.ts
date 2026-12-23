import { describe, expect, it } from 'vitest';

import { OrderRoutingSettings, OrderRoutingSettingsWrite, ShipsFromWrite } from '../src/order-routing';

describe('order routing settings (Order to Invoice brief, approved 22 Dec 2026)', () => {
	it('reads an old "suggest" as a manager deciding, drops the old split choices, and defaults to automatic', () => {
		expect(OrderRoutingSettings.parse({ mode: 'suggest', split: 'under_limit', splitLimitINR: 500 })).toEqual({
			mode: 'manual',
			updatedAt: null,
			updatedBy: null,
		});
		expect(OrderRoutingSettings.parse({}).mode).toBe('auto');
		expect(OrderRoutingSettings.parse({ mode: 'auto_no_split' }).mode).toBe('auto_no_split');
		expect(OrderRoutingSettings.safeParse({ mode: 'nearest' }).success).toBe(false);
		expect(OrderRoutingSettingsWrite.safeParse({ mode: 'suggest' }).success).toBe(false);
	});

	it('allows "after a transfer" only with one place', () => {
		expect(ShipsFromWrite.parse({ locationId: 'loc_a', afterTransfer: true, revision: 1 }).afterTransfer).toBe(
			true,
		);
		expect(ShipsFromWrite.safeParse({ locationId: null, afterTransfer: true, revision: 1 }).success).toBe(false);
		expect(
			ShipsFromWrite.safeParse({ locationId: 'loc_a', lines: { l1: 'loc_b' }, afterTransfer: true, revision: 1 })
				.success,
		).toBe(false);
		expect(
			ShipsFromWrite.parse({ locationId: null, lines: { l1: 'loc_a', l2: 'loc_b' }, revision: 1 }).lines,
		).toEqual({
			l1: 'loc_a',
			l2: 'loc_b',
		});
	});
});
