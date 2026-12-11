import { beforeEach, describe, expect, it, vi } from 'vitest';

import { addReceiptTdsRows } from '../src/migrations/receipt-tds-rows';

/** Migration 0026 (audit F-15) with its two models as in-memory stand-ins: no database. */
const { world } = vi.hoisted(() => ({
	world: {
		tds: [] as Array<Record<string, unknown>>,
		entries: [] as Array<Record<string, unknown>>,
		filters: [] as unknown[],
	},
}));

const matches = (row: Record<string, unknown>, filter: Record<string, unknown>) =>
	Object.entries(filter).every(([key, value]) => row[key] === value);

vi.mock('../src/models/index', () => ({
	TdsReceivableModel: {
		find: (filter: unknown) => ({
			lean: () => ({ exec: async () => (world.filters.push(filter), world.tds) }),
		}),
	},
	LedgerEntryModel: {
		exists: (filter: Record<string, unknown>) => ({
			exec: async () => (world.entries.some((row) => matches(row, filter)) ? { _id: 'x' } : null),
		}),
		findOne: (filter: Record<string, unknown>) => ({
			lean: () => ({ exec: async () => world.entries.find((row) => matches(row, filter)) ?? null }),
		}),
		create: async (row: Record<string, unknown>) => void world.entries.push(row),
	},
}));

const receipt = (documentId: string, over: Record<string, unknown> = {}) => ({
	_id: `led_${documentId}`,
	businessId: 'biz_kb',
	side: 'receivable',
	kind: 'receipt',
	amountINR: -65_570,
	documentType: 'receipt',
	documentId,
	documentNumber: 'RC/25-26/000006',
	at: '2025-05-20T18:29:59.999Z',
	by: 'adm_owner',
	...over,
});

describe('migration 0026: the TDS row on business receipts (F-15)', () => {
	beforeEach(() => {
		world.tds = [];
		world.entries = [];
		world.filters = [];
	});

	it('adds the TDS row beside each receipt that has none, once', async () => {
		world.entries = [receipt('rcpt_1'), receipt('rcpt_2', { documentNumber: null })];
		world.tds = [
			{ amountINR: 630, section: '194Q', receiptId: 'rcpt_1' },
			{ amountINR: 306, section: '194Q', receiptId: 'rcpt_2' },
		];
		expect(await addReceiptTdsRows()).toBe(
			"2 receipts with TDS got the row that clears it from the customer's account",
		);
		expect(world.filters).toEqual([{ receiptId: { $type: 'string' } }]);
		expect(world.entries.filter((row) => row['kind'] === 'tdsDeducted')).toEqual([
			expect.objectContaining({
				businessId: 'biz_kb',
				side: 'receivable',
				amountINR: -630,
				documentType: 'receipt',
				documentId: 'rcpt_1',
				documentNumber: 'RC/25-26/000006',
				note: '194Q',
				at: '2025-05-20T18:29:59.999Z',
				by: 'adm_owner',
			}),
			expect.objectContaining({ amountINR: -306, documentId: 'rcpt_2', documentNumber: null }),
		]);
		expect(await addReceiptTdsRows()).toBe(
			"0 receipts with TDS got the row that clears it from the customer's account",
		);
	});

	it('leaves TDS that no business receipt holds, and says one receipt in the singular', async () => {
		world.entries = [receipt('rcpt_1')];
		world.tds = [
			{ amountINR: 630, section: '194Q', receiptId: 'rcpt_1' },
			{ amountINR: 50, section: '194H', receiptId: 'rcpt_gone' },
		];
		expect(await addReceiptTdsRows()).toBe(
			"1 receipt with TDS got the row that clears it from the customer's account",
		);
		expect(world.entries).toHaveLength(2);
	});
});
