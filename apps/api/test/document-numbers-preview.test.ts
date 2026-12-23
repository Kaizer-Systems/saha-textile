import { counterId } from '@saha-textile/adapters-db-mongo';
import type { NumberSeriesKey } from '@saha-textile/contracts';
import { LAW_YEARS } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { DocumentNumbersService } from '../src/orders-setup/document-numbers.service';

/** The number a document would get, without taking it (accounts brief E1's "When posted it is numbered …"). */

describe('a series number previewed', () => {
	it('formats the next number without taking it or locking the series', async () => {
		const series = (prefix: string, reset: 'fy' | 'never', digits = 4) => ({
			prefix,
			separator: '/',
			includeFinancialYear: reset === 'fy',
			digits,
			reset,
		});
		const settings = {
			series: {
				stockAdjustment: series('SA', 'fy'),
				deliveryChallan: series('DC', 'fy', 6),
				journal: series('JV', 'never', 6),
			},
		};
		const numbering = { get: vi.fn(async () => settings), lock: vi.fn() };
		const peeked: string[] = [];
		const allocator = {
			issue: vi.fn(),
			peek: vi.fn(async (key: NumberSeriesKey) => (peeked.push(counterId(key)), 4)),
		};
		const numbers = new DocumentNumbersService(
			numbering as never,
			allocator as never,
			{ ruleSetEntries: async () => LAW_YEARS.entries },
			{ getProfile: async () => null },
			// A company with no GST registration; no order has a tax invoice.
			{ registrationIdAt: async () => null, home: async () => null },
			{ listForOrder: async () => [] },
		);
		expect(await numbers.preview('stockAdjustment', { date: new Date('2026-11-22T06:00:00.000Z') })).toBe(
			'SA/26-27/0004',
		);
		expect(await numbers.preview('deliveryChallan', { date: '2026-11-22', gstRegistrationId: 'gst_wb' })).toBe(
			'DC/26-27/000004',
		);
		expect(await numbers.preview('journal', { date: '2026-11-22' })).toBe('JV/000004');
		expect(peeked).toEqual(['doc:stockAdjustment:2026-27', 'DC@gst_wb:2026-27', 'doc:journal:all']);
		expect(allocator.issue).not.toHaveBeenCalled();
		expect(numbering.lock).not.toHaveBeenCalled();
	});
});
