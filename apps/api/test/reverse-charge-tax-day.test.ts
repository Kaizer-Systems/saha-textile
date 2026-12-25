import type { ExpenseBill } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BillTaxDay } from '../src/self-invoices/reverse-charge-tax-day';

/**
 * The day the tax on a bill under reverse charge counts on, when the bill is paid with money the supplier already held.
 * The supplier holds ₹500 from before the books started (10 March) and ₹300 paid ahead on 20 October; the bill's own
 * self-invoice is of 10 November. The oldest money is used first, and the day of the ₹500 lies in the earlier books'
 * returns, so it gives the bill no day here.
 */
const CONTEXT = {} as never;
const SAVE = { at: '2026-11-12T06:00:00.000Z', by: 'adm_1' };
const RULES = [
	{
		key: 'rcm_tax_period',
		code: 'earliest',
		label: { en: 'The earliest day' },
		value: null,
		from: '2017-07-01',
		to: null,
	},
];
const setOff = (date: string, amountINR: number) => ({ id: `so_${date}`, date, amountINR });
const bill = (id: string, setOffs: object[]) =>
	({ id, supplierId: 'sup_1', selfInvoiceId: `si_${id}`, businessSetOffs: [], setOffs }) as unknown as ExpenseBill;

function follow(paid: ExpenseBill, others: ExpenseBill[] = []) {
	const save = vi.fn(async () => undefined);
	const service = new BillTaxDay(
		{
			get: async () => ({
				id: 'si_1',
				status: 'issued',
				date: '2026-11-10',
				gstRegistrationId: 'gst_1',
				version: 3,
			}),
			save,
		} as never,
		{
			forDocument: async () => [],
			forSupplier: async () => [
				{
					id: 'pv_1',
					against: { kind: 'supplierAdvance' },
					status: 'paid',
					date: '2026-10-20',
					amountINR: 300,
				},
				{
					id: 'pv_2',
					against: { kind: 'supplierAdvance' },
					status: 'cancelled',
					date: '2026-09-01',
					amountINR: 900,
				},
				{ id: 'pv_3', against: { kind: 'expenseBill' }, status: 'paid', date: '2026-08-01', amountINR: 900 },
			],
		} as never,
		{ list: async () => [paid, ...others] } as never,
		{ list: async () => [] } as never,
		{ ruleSetEntries: async () => RULES } as never,
		{
			forBusiness: async () => [
				{ side: 'payable', kind: 'advance', status: 'standing', date: '2026-03-10', amountINR: 500 },
				{ side: 'payable', kind: 'advance', status: 'undone', date: '2026-03-01', amountINR: 900 },
				{ side: 'payable', kind: 'bill', status: 'standing', date: '2026-02-01', amountINR: 900 },
			],
		} as never,
	);
	return { save, done: service.follow(paid, {}, SAVE, CONTEXT) };
}

describe('the tax day of a bill paid with money the supplier held', () => {
	it('is the day of the advance it used, once the money from before the books is used up: 600 is 500 and 100', async () => {
		const { save, done } = follow(bill('eb_1', [setOff('2026-11-12', 600)]));
		await done;
		expect(save).toHaveBeenCalledWith(
			expect.objectContaining({ taxOn: '2026-10-20', updatedAt: SAVE.at, updatedBy: 'adm_1' }),
			3,
			CONTEXT,
		);
	});

	it('stays the self-invoice’s own while only money from before the books paid it: 450 of the 500', async () => {
		const { save, done } = follow(bill('eb_1', [setOff('2026-11-12', 450)]));
		await done;
		expect(save).not.toHaveBeenCalled();
	});

	it('counts what the supplier’s other bills used first: 500 went on one, so 200 comes out of October’s', async () => {
		const { save, done } = follow(bill('eb_1', [setOff('2026-11-12', 200)]), [
			bill('eb_2', [setOff('2026-11-05', 500)]),
			{ ...bill('eb_3', []), setOffs: undefined } as unknown as ExpenseBill,
		]);
		await done;
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ taxOn: '2026-10-20' }), 3, CONTEXT);
	});
});
