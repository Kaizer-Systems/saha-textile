import { ExpenseBill as ExpenseBillSchema, type ExpenseBill, type ExpenseBillWrite } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ExpenseBillsService } from '../src/expense-bills/expense-bills';
import { payingCash } from './cash-memory';

/**
 * Brief 26 revision 10, H2: DigitalOcean's US$ 48.00 bill at ₹ 84.20. A supplier outside India bills in its own
 * currency; the GST is ours under reverse charge, and posting makes the self-invoice for it.
 */

const now = new Date('2026-11-25T10:00:00.000Z');
const refusal = (code: string) => ({ response: { message: code } });
const DO = {
	id: 'sup_do',
	shortName: '',
	legalName: 'DigitalOcean LLC',
	gstin: null,
	stateCode: '96',
	paymentTermsDays: 0,
	address: { line: '101 Avenue of the Americas', city: 'New York', pin: '' },
	abroad: { countryCode: 'US', currency: 'USD' },
};
const SUPPLIERS: Record<string, unknown> = {
	sup_do: DO,
	sup_wb: {
		...DO,
		id: 'sup_wb',
		legalName: 'Kolkata Rentals',
		gstin: '19AAACK1234A1Z5',
		stateCode: '19',
		abroad: null,
	},
};
const LOCATIONS = [{ id: 'loc_bar', name: 'Barasat', active: true, stateCode: '19', gstRegistrationId: 'reg_wb' }];
const REGISTRATIONS = [
	{ id: 'reg_wb', gstin: '19DBYPS6736R1ZZ', terms: [{ from: '2020-01-01', kind: 'regular', scheme: 'monthly' }] },
];
const CHART = {
	groups: [],
	ledgers: [{ id: 'led_software', name: 'Software and hosting', nature: 'expense', active: true, handPosting: true }],
};
const write = (over: Partial<ExpenseBillWrite> = {}): ExpenseBillWrite => ({
	supplierId: 'sup_do',
	billNumber: 'INV-2026-11-88214',
	billDate: '2026-11-01',
	locationId: 'loc_bar',
	lines: [
		{
			expenseLedgerId: 'led_software',
			what: 'Droplets, November',
			sac: '998315',
			taxableINR: 0,
			gstRatePct: 18,
			credit: 'claim',
			blockedClause: '',
			foreignAmount: 48,
		},
	],
	note: '',
	rateINR: 84.2,
	...over,
});

function build(options: { selfInvoices?: boolean; stored?: ExpenseBill; invoice?: unknown; suppliers?: boolean } = {}) {
	const bills = {
		get: vi.fn(async () => options.stored),
		save: vi.fn(async (next: ExpenseBill) => next),
	};
	const ledger = {
		post: vi.fn(async () => ({ id: 'jv_9' })),
		voucherByKey: vi.fn(async () => null),
		chart: async () => CHART,
	};
	const numbers = {
		issue: vi.fn(async (kind: string) => (kind === 'selfInvoice' ? 'SI/26-27/000003' : 'EB/26-27/000041')),
	};
	const selfInvoices = {
		insert: vi.fn(async () => undefined),
		get: vi.fn(async () => options.invoice ?? null),
		save: vi.fn(async (next: unknown) => next),
	};
	const service = payingCash(
		new ExpenseBillsService(
			bills as never,
			{ findById: async (id: string) => (options.suppliers === false ? null : (SUPPLIERS[id] ?? null)) } as never,
			{ list: async () => LOCATIONS } as never,
			{ listRegistrations: async () => REGISTRATIONS } as never,
			ledger as never,
			numbers as never,
			{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ tx: 1 }) } as never,
			{ insert: vi.fn(), forDocument: vi.fn() } as never,
			{ append: vi.fn() } as never,
			null,
			options.selfInvoices === false ? null : (selfInvoices as never),
			options.selfInvoices === false
				? null
				: ({
						listAll: async () => [
							{ code: 'INR', rateFromINR: 1 },
							{ code: 'USD', rateFromINR: 0.011876 },
						],
					} as never),
		),
	);
	return { service, bills, ledger, numbers, selfInvoices };
}

describe('a bill from a supplier outside India', () => {
	it('offers each currency set up with today’s rate, and none when currencies can’t be read', async () => {
		expect((await build().service.form()).currencies).toEqual([{ code: 'USD', inrPerUnit: 84.2034 }]);
		expect((await build({ selfInvoices: false }).service.form()).currencies).toEqual([]);
	});

	it('is in the supplier’s currency at the bill’s rate, owes the taxable value, and pays IGST under reverse charge', async () => {
		const { service } = build();
		const saved = await service.create(write({ rateINR: 84.2 }), now);
		expect(saved).toMatchObject({
			currency: 'USD',
			foreignTotal: 48,
			reverseCharge: true,
			interState: true,
			taxableINR: 4_041.6,
			igstINR: 727.49,
			totalINR: 4_041.6,
			lines: [{ taxableINR: 4_041.6, foreignAmount: 48 }],
		});
		// A line left without its amount counts nothing.
		const blank = await service.create(
			write({ lines: [write().lines[0] as never, { ...write().lines[0], foreignAmount: null } as never] }),
			now,
		);
		expect(blank).toMatchObject({ foreignTotal: 48, taxableINR: 4_041.6 });
		// A supplier abroad may also bill in rupees: no conversion, still reverse charge.
		const inRupees = await service.create(
			write({ currency: 'INR', rateINR: null, lines: [{ ...write().lines[0], taxableINR: 4_000 } as never] }),
			now,
		);
		expect(inRupees).toMatchObject({ reverseCharge: true, taxableINR: 4_000, totalINR: 4_000 });
		expect(inRupees).not.toHaveProperty('foreignTotal');
	});

	it('needs a rate for any currency but rupees, and keeps suppliers in India to rupees', async () => {
		const { service } = build();
		await expect(service.create(write({ rateINR: null }), now)).rejects.toMatchObject(
			refusal('expense_bill_rate_needed'),
		);
		await expect(service.create(write({ supplierId: 'sup_wb', currency: 'USD' }), now)).rejects.toMatchObject(
			refusal('expense_bill_rupees_in_india'),
		);
	});

	it('makes the self-invoice for the reverse charge when posted, as an import of services on the bill’s voucher', async () => {
		const draft = ExpenseBillSchema.parse({
			...write(),
			...(await build().service.create(write(), now)),
			id: 'eb_do',
			version: 0,
		});
		const { service, numbers, selfInvoices, ledger } = build({ stored: draft });
		const posted = await service.post('eb_do', { userId: 'adm_ca' } as never, now);
		// Numbered by the bill's own day, given as a day.
		expect(numbers.issue).toHaveBeenCalledWith('selfInvoice', { date: '2026-11-01' }, { tx: 1 });
		expect(ledger.post).toHaveBeenCalledTimes(1);
		expect(selfInvoices.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				number: 'SI/26-27/000003',
				status: 'issued',
				importOfServices: true,
				expenseBillId: 'eb_do',
				journalVoucherId: 'jv_9',
				gstRegistrationId: 'reg_wb',
				placeOfSupply: '19',
				supplierAddress: '101 Avenue of the Americas, New York',
				supplierStateCode: '96',
				taxableINR: 4_041.6,
				igstINR: 727.49,
				totalINR: 4_769.09,
				rule: expect.objectContaining({ key: 'import_of_services', code: '998315', ratePercent: 18 }),
			}),
			{ tx: 1 },
		);
		expect(posted).toMatchObject({
			selfInvoiceId: expect.stringMatching(/^si_/),
			selfInvoiceNumber: 'SI/26-27/000003',
		});
	});

	it('still makes it when the supplier or the location has gone since the draft, and refuses with no self-invoices', async () => {
		const draft = ExpenseBillSchema.parse({
			...(await build().service.create(write(), now)),
			id: 'eb_do',
			version: 0,
		});
		const orphan = build({ stored: { ...draft, locationId: 'loc_gone' }, suppliers: false });
		await orphan.service.post('eb_do', undefined, now);
		expect(orphan.selfInvoices.insert).toHaveBeenCalledWith(
			expect.objectContaining({
				supplierAddress: '',
				supplierStateCode: '96',
				gstRegistrationId: null,
				placeOfSupply: '',
			}),
			{ tx: 1 },
		);
		const without = build({ stored: draft, selfInvoices: false });
		await expect(without.service.post('eb_do', undefined, now)).rejects.toMatchObject(
			refusal('self_invoices_unavailable'),
		);
	});

	it('cancels its self-invoice with it, and cancels the bill alone when the self-invoice is gone', async () => {
		const posted = ExpenseBillSchema.parse({
			...(await build().service.create(write(), now)),
			id: 'eb_do',
			number: 'EB/26-27/000041',
			status: 'posted',
			selfInvoiceId: 'si_1',
			version: 1,
		});
		const invoice = { id: 'si_1', status: 'issued', version: 0 };
		const { service, selfInvoices } = build({ stored: posted, invoice });
		await service.cancel('eb_do', 'Billed twice', { userId: 'adm_ca' } as never, now);
		expect(selfInvoices.save).toHaveBeenCalledWith(
			expect.objectContaining({
				id: 'si_1',
				status: 'cancelled',
				cancelReason: 'Billed twice',
				cancelledBy: 'adm_ca',
			}),
			0,
			{ tx: 1 },
		);
		const gone = build({ stored: posted });
		await gone.service.cancel('eb_do', 'Billed twice', undefined, now);
		expect(gone.selfInvoices.save).not.toHaveBeenCalled();
		const none = build({ stored: posted, selfInvoices: false });
		await expect(none.service.cancel('eb_do', 'Billed twice', undefined, now)).resolves.toMatchObject({
			status: 'cancelled',
		});
	});
});

describe('paying a bill from abroad', () => {
	async function posted(over: Partial<ExpenseBillWrite> = {}) {
		const draft = await build().service.create(write(over), now);
		return ExpenseBillSchema.parse({
			...draft,
			id: 'eb_do',
			number: 'EB/26-27/000041',
			status: 'posted',
			version: 1,
		});
	}
	const pay = (over: Record<string, unknown> = {}) =>
		({
			amountINR: 4_034.4,
			paidOn: '2026-11-05',
			mode: 'cash',
			reference: 'SWIFT 88214',
			paidFromLedgerId: null,
			version: 1,
			tds: null,
			foreignAmount: 48,
			remittance: { form15caAck: '123456789012345', form15cbMediaId: null, notNeeded: false },
			...over,
		}) as never;

	it('settles the US$ 48 at the bill’s rate and books the bank’s cheaper rate as exchange gain', async () => {
		const { service, ledger } = build({ stored: await posted() });
		const { bill, voucher } = await service.pay('eb_do', pay(), { userId: 'adm_ca' } as never, now);
		const lines = (ledger.post.mock.calls[0] as unknown as [{ lines: unknown[] }])[0].lines;
		expect(lines).toEqual([
			expect.objectContaining({ ledger: { role: 'creditors_control' }, debitPaise: 404_160 }),
			expect.objectContaining({ ledger: { role: 'cash' }, creditPaise: 403_440 }),
			expect.objectContaining({ ledger: { role: 'exchange_difference' }, creditPaise: 720 }),
		]);
		expect(voucher).toMatchObject({
			amountINR: 4_034.4,
			foreign: { currency: 'USD', amount: 48, rateINR: 84.05 },
			exchangeINR: 7.2,
			remittance: { form15caAck: '123456789012345', notNeeded: false },
		});
		expect(bill.paidINR).toBe(4_041.6);
	});

	it('settles at the bill’s rate to the paisa, half up, and a loss on exchange like a gain (owner money rule, 19 Dec 2026)', async () => {
		const line = { ...write().lines[0], foreignAmount: 100.03 } as never;
		const { service } = build({ stored: await posted({ rateINR: 83.5, lines: [line] }) });
		// US$ 100.03 at ₹83.50 is ₹8,352.505: ₹8,352.51 (the old rounding gave ₹8,352.50); the bank took ₹8,352.52.
		const { bill, voucher } = await service.pay(
			'eb_do',
			pay({ amountINR: 8_352.52, foreignAmount: 100.03 }),
			{ userId: 'adm_ca' } as never,
			now,
		);
		expect(voucher.exchangeINR).toBe(-0.01);
		expect(bill.paidINR).toBe(8_352.51);
	});

	it('refuses TDS on it until the CA answers, and more than the bill', async () => {
		const { service } = build({ stored: await posted() });
		await expect(
			service.pay('eb_do', pay({ tds: { section: '195', ratePct: 10 } }), undefined, now),
		).rejects.toMatchObject(refusal('expense_bill_tds_abroad_waits'));
		await expect(service.pay('eb_do', pay({ foreignAmount: 49 }), undefined, now)).rejects.toMatchObject(
			refusal('overpayment'),
		);
	});

	it('refuses paying a bill from abroad with no answer to the remittance rules, and takes any one of them (F-12)', async () => {
		const { service } = build({ stored: await posted() });
		for (const remittance of [
			undefined,
			null,
			{ form15caAck: null, form15cbMediaId: null, notNeeded: false },
			{ form15caAck: '   ', form15cbMediaId: null, notNeeded: false },
		])
			await expect(service.pay('eb_do', pay({ remittance }), undefined, now)).rejects.toMatchObject(
				refusal('expense_bill_remittance_needed'),
			);
		for (const remittance of [
			{ form15caAck: null, form15cbMediaId: null, notNeeded: true },
			{ form15caAck: null, form15cbMediaId: 'med_15cb', notNeeded: false },
		]) {
			const fresh = build({ stored: await posted() });
			const { voucher } = await fresh.service.pay('eb_do', pay({ remittance }), undefined, now);
			expect(voucher.remittance).toEqual(remittance);
		}
	});

	it('pays a bill in rupees by its rupees; a supplier abroad still answers the remittance rules, one in India never (F-12)', async () => {
		const rupees = await posted({
			currency: 'INR',
			rateINR: null,
			lines: [{ ...write().lines[0], taxableINR: 4_000 } as never],
		});
		// Money to a supplier abroad is a remittance abroad whatever currency the bill is in.
		await expect(
			build({ stored: rupees }).service.pay(
				'eb_do',
				pay({ amountINR: 4_000, foreignAmount: 48, remittance: undefined }),
				undefined,
				now,
			),
		).rejects.toMatchObject(refusal('expense_bill_remittance_needed'));
		const notNeeded = { form15caAck: null, form15cbMediaId: null, notNeeded: true };
		const { bill, voucher } = await build({ stored: rupees }).service.pay(
			'eb_do',
			pay({ amountINR: 4_000, foreignAmount: 48, remittance: notNeeded }),
			undefined,
			now,
		);
		expect([bill.paidINR, voucher.remittance]).toEqual([4_000, notNeeded]);
		expect(voucher).not.toHaveProperty('foreign');
		const india = await posted({
			supplierId: 'sup_wb',
			rateINR: null,
			lines: [{ ...write().lines[0], gstRatePct: 0, taxableINR: 1_000 } as never],
		});
		const domestic = await build({ stored: india }).service.pay(
			'eb_do',
			pay({ amountINR: 1_000, remittance: undefined }),
			undefined,
			now,
		);
		expect([domestic.bill.paidINR, domestic.voucher.remittance]).toEqual([1_000, null]);
	});
});
