import type { ExpenseBill } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BillTaxDay, changedMeanwhile } from '../src/self-invoices/reverse-charge-tax-day';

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

interface Around {
	others?: ExpenseBill[];
	/** The bill's self-invoice where it isn't the one issued on 10 November. */
	invoice?: Record<string, unknown> | null;
	/** Payments made against the bill itself. */
	paidOnBill?: { id: string; status: string; date: string }[];
	/** Returns filed. */
	filings?: Record<string, unknown>[];
	change?: { paidOn?: string; without?: string };
}
function build(paid: ExpenseBill, { others = [], invoice, paidOnBill = [], filings = [] }: Around = {}) {
	const save = vi.fn(async () => undefined);
	const issued = { id: 'si_1', status: 'issued', date: '2026-11-10', gstRegistrationId: 'gst_1', version: 3 };
	const service = new BillTaxDay(
		{ get: async () => (invoice === null ? null : { ...issued, ...invoice }), save } as never,
		{
			forDocument: async () => paidOnBill,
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
		{ list: async () => filings } as never,
		{ ruleSetEntries: async () => RULES } as never,
		{
			forBusiness: async () => [
				{ side: 'payable', kind: 'advance', status: 'standing', date: '2026-03-10', amountINR: 500 },
				{ side: 'payable', kind: 'advance', status: 'undone', date: '2026-03-01', amountINR: 900 },
				{ side: 'payable', kind: 'bill', status: 'standing', date: '2026-02-01', amountINR: 900 },
			],
		} as never,
	);
	return { save, service };
}
function follow(paid: ExpenseBill, around: Around = {}) {
	const { save, service } = build(paid, around);
	return { save, done: service.follow(paid, around.change ?? {}, SAVE, CONTEXT) };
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
		const { save, done } = follow(bill('eb_1', [setOff('2026-11-12', 200)]), {
			others: [
				bill('eb_2', [setOff('2026-11-05', 500)]),
				{ ...bill('eb_3', []), setOffs: undefined } as unknown as ExpenseBill,
			],
		});
		await done;
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ taxOn: '2026-10-20' }), 3, CONTEXT);
	});
});

describe('the tax day of a bill paid through its own payment vouchers', () => {
	const PAID = [
		{ id: 'pv_7', status: 'paid', date: '2026-10-28' },
		{ id: 'pv_8', status: 'cancelled', date: '2026-09-02' },
	];

	it('is the first day it was paid, and goes back when that payment is cancelled', async () => {
		const paid = follow(bill('eb_1', []), { paidOnBill: PAID });
		await paid.done;
		expect(paid.save).toHaveBeenCalledWith(expect.objectContaining({ taxOn: '2026-10-28' }), 3, CONTEXT);
		const cancelled = follow(bill('eb_1', []), {
			paidOnBill: PAID,
			invoice: { taxOn: '2026-10-28' },
			change: { without: 'pv_7' },
		});
		await cancelled.done;
		expect(cancelled.save).toHaveBeenCalledWith(expect.objectContaining({ taxOn: '2026-11-10' }), 3, CONTEXT);
	});

	it('is nothing to keep for a self-invoice that is no longer issued, or has no day yet', async () => {
		for (const invoice of [null, { status: 'cancelled' }, { date: null }]) {
			const { save, done } = follow(bill('eb_1', []), { paidOnBill: PAID, invoice });
			await done;
			expect(save).not.toHaveBeenCalled();
		}
	});

	it('refuses the payment when someone else saved the self-invoice at that moment', async () => {
		const { save, service } = build(bill('eb_1', []), { paidOnBill: PAID });
		save.mockRejectedValueOnce(new Error('self_invoice_changed'));
		await expect(service.follow(bill('eb_1', []), {}, SAVE, CONTEXT)).rejects.toMatchObject({
			status: 409,
			response: { message: 'self_invoice_changed' },
		});
	});
});

describe('whether the return holding a bill’s reverse-charge tax is filed', () => {
	const filing = (returnType: string, month: string, gstRegistrationId = 'gst_1') => ({
		gstRegistrationId,
		returnType,
		month,
		months: [month],
	});
	const filed = (around: Around, over: object = {}) =>
		build(bill('eb_1', []), around).service.inFiledReturn({ ...bill('eb_1', []), ...over });

	it('goes by the day the tax counts on, else the self-invoice’s own, and by that registration’s return', async () => {
		expect(await filed({ filings: [filing('GSTR-3B', '2026-11')] })).toBe(true);
		expect(await filed({ filings: [filing('CMP-08', '2026-11')] })).toBe(true);
		expect(await filed({ filings: [filing('GSTR-3B', '2026-11')], invoice: { taxOn: '2026-12-02' } })).toBe(false);
		expect(await filed({ filings: [filing('GSTR-1', '2026-11'), filing('GSTR-3B', '2026-11', 'gst_2')] })).toBe(
			false,
		);
	});

	it('is no for a bill with no self-invoice, one that is gone, and one without a day', async () => {
		const filings = [filing('GSTR-3B', '2026-11')];
		expect(await filed({ filings }, { selfInvoiceId: null })).toBe(false);
		expect(await filed({ filings, invoice: null })).toBe(false);
		expect(await filed({ filings, invoice: { date: null } })).toBe(false);
	});
});

describe('a save that did not go through', () => {
	it('is refused when someone else’s came first; any other error of the store stays a fault', () => {
		const refused = (code: string) => {
			try {
				return changedMeanwhile(new Error(code));
			} catch (error) {
				return error;
			}
		};
		for (const code of ['self_invoice_changed', 'payment_voucher_changed'])
			expect(refused(code)).toMatchObject({ status: 409, response: { message: code } });
		const down = new Error('connection closed');
		expect(() => changedMeanwhile(down)).toThrow(down);
		expect(() => changedMeanwhile('down')).toThrow('down');
	});
});
