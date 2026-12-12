import { describe, expect, it, vi } from 'vitest';

import { BooksPostingService } from '../src/ledger/books-posting';
import { StockAdjustmentBooks } from '../src/purchasing/stock-adjustment-books';
import { hsnRateTemplates } from './hsn-rates-memory';

/**
 * A count's differences booked to the closing year (audit 2 A-27, second-pass review): the stock voucher dated the
 * year's last day as a year-end adjustment, the input tax taken back as its own voucher in the first open GST month,
 * never a filed one.
 */

function setup(
	closed: string[] = [],
	locations: unknown[] = [
		{ id: 'loc_wh', active: true, warehouse: true, gstRegistrationId: 'reg_wb', createdAt: '2026-01-01' },
	],
) {
	const ledger = {
		post: vi.fn(async (request: { idempotencyKey: string }) => ({
			id: `jv_${request.idempotencyKey}`,
			number: `JV/${request.idempotencyKey}`,
		})),
		closedForInputTax: vi.fn(async (_registration: string | null) => new Set(closed)),
	};
	const none = {} as never;
	const service = new BooksPostingService(
		ledger as never,
		none,
		{ list: async () => locations } as never,
		none,
		none,
		none,
		{ booksSetUp: async () => true } as never,
	);
	return { service, ledger, posted: () => ledger.post.mock.calls.map(([request]) => request) };
}

const shortage = {
	id: 'sc_1:v1',
	number: 'SA/26-27/0009',
	action: 'remove' as const,
	outcome: 'writtenOff' as const,
	reasonCode: 'manual_recount_correction' as const,
	valueINR: 620,
	inputTaxINR: 31,
	at: '2027-03-31T06:30:00.000Z',
	locationId: 'loc_wh',
};

describe('a count’s differences in the closing year (A-27)', () => {
	it('posts the stock voucher as a year-end adjustment on the year’s last day, the input tax on its own day', async () => {
		const { service, posted } = setup();
		const done = await service.stockAdjusted(shortage, {} as never, 'adm_1', {
			yearEndAdjustment: true,
			inputTaxOn: '2027-04-20',
			inputTaxNote: 'count SC/27-28/000001',
		});
		expect(done).toEqual({ journalNumber: 'JV/stockAdjustment:sc_1:v1', itcINR: 31 });
		expect(posted()).toEqual([
			expect.objectContaining({
				date: '2027-03-31',
				narration: 'Stock adjustment SA/26-27/0009',
				yearEndAdjustment: true,
				lines: [
					{ ledger: { role: 'stock_loss' }, debitPaise: 62_000, locationId: 'loc_wh' },
					{ ledger: { role: 'stock_in_hand' }, creditPaise: 62_000, locationId: 'loc_wh' },
				],
			}),
			expect.objectContaining({
				date: '2027-04-20',
				idempotencyKey: 'stockAdjustment:sc_1:v1:itc',
				narration:
					'Input tax reversed on stock short at count SC/27-28/000001 (adjustment SA/26-27/0009), s.17(5)(h)',
				source: { type: 'purchaseItcReversal', id: 'sc_1:v1', number: 'SA/26-27/0009' },
				lines: [
					{ ledger: { role: 'stock_loss' }, debitPaise: 3_100, locationId: 'loc_wh' },
					{ ledger: { role: 'input_cgst' }, creditPaise: 1_550, locationId: 'loc_wh' },
					{ ledger: { role: 'input_sgst' }, creditPaise: 1_550, locationId: 'loc_wh' },
				],
			}),
		]);
		expect(posted()[1]).not.toHaveProperty('yearEndAdjustment');
	});

	it('posts a surplus alone, an ordinary voucher, and the input tax alone when the stock has no value', async () => {
		const surplus = setup();
		await surplus.service.stockAdjusted({ ...shortage, action: 'add', outcome: null }, {} as never, null, {
			yearEndAdjustment: false,
			inputTaxOn: '2027-04-20',
			inputTaxNote: 'count SC/27-28/000001',
		});
		expect(surplus.posted()).toHaveLength(1);
		expect(surplus.posted()[0]).not.toHaveProperty('yearEndAdjustment');
		const taxOnly = setup();
		expect(
			await taxOnly.service.stockAdjusted({ ...shortage, valueINR: 0 }, {} as never, null, {
				yearEndAdjustment: true,
				inputTaxOn: '2027-04-20',
				inputTaxNote: 'count SC/27-28/000001',
			}),
		).toEqual({ journalNumber: 'JV/stockAdjustment:sc_1:v1:itc', itcINR: 31 });
	});
});

describe('the GST month an input tax reversal goes into (A-27)', () => {
	it('is the year end while its month is open, else the first open month’s last day, else the count’s own day', async () => {
		expect(await setup().service.inputTaxDay('2027-03-31', '2027-06-10', 'loc_wh')).toBe('2027-03-31');
		expect(await setup(['2027-03']).service.inputTaxDay('2027-03-31', '2027-06-10', 'loc_wh')).toBe('2027-04-30');
		expect(
			await setup(['2027-03', '2027-04', '2027-05']).service.inputTaxDay('2027-03-31', '2027-06-10', null),
		).toBe('2027-06-10');
		expect(await setup(['2027-03', '2027-04']).service.inputTaxDay('2027-03-31', '2027-04-20', null)).toBe(
			'2027-04-20',
		);
		const { service, ledger } = setup(
			[],
			[{ id: 'loc_wh', active: true, warehouse: true, createdAt: '2026-01-01' }],
		);
		await service.inputTaxDay('2027-03-31', '2027-04-20', 'loc_gone');
		expect(ledger.closedForInputTax).toHaveBeenCalledWith(null);
	});

	it('is passed on by the stock adjustment books', async () => {
		const books = {
			inputTaxDay: vi.fn(async () => '2027-04-30'),
			stockAdjusted: vi.fn(async (..._args: unknown[]) => ({ journalNumber: 'JV/1', itcINR: 5 })),
		};
		const adjustments = new StockAdjustmentBooks({} as never, books as never, hsnRateTemplates);
		expect(await adjustments.inputTaxDay('2027-03-31', '2027-06-10', 'loc_wh')).toBe('2027-04-30');
		const yearEnd = { yearEndAdjustment: true, inputTaxOn: '2027-04-30', inputTaxNote: 'count SC/1' };
		await adjustments.posted(
			{
				id: 'a',
				action: 'remove',
				quantity: 1,
				reasonCode: null,
				outcome: 'writtenOff',
				hsnCode: null,
				valueINR: 100,
			},
			'SA/1',
			{} as never,
			null,
			new Date('2027-03-31T06:30:00.000Z'),
			yearEnd,
		);
		expect(books.stockAdjusted.mock.calls[0]?.[3]).toEqual(yearEnd);
	});
});
