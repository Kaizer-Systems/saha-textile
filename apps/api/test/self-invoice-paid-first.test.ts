import type { GstReturnFiling, PaymentVoucher, SelfInvoice, TaxRuleEntry } from '@saha-textile/contracts';
import { GST_LAW, GST_LAW_SET, GST_RETURN_RULES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { dayChecks, dayRefusal } from './day-checks';
import { payingCash } from './cash-memory';
import { NO_OPENINGS } from './no-openings';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('si_problem_', 'pur_problem_', 'eb_problem_', 'location_problem_');

/**
 * Audit C4-1.11: rent of ₹30,000 received on 1 June is paid on 25 June and its self-invoice made on 10 July 2026. The
 * payment is taken on its true day, and the ₹5,400 of reverse-charge tax counts once, in the return the GST return rules
 * say: today's (the self-invoice's month) and the CA's other possible answer (the earlier of the two), with June's return
 * open, filed, and the payment cancelled.
 */
const ISSUED_AT = new Date('2026-07-10T06:30:00.000Z');
const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;
const EARLIEST = GST_RETURN_RULES.entries.map((entry) =>
	entry.key === 'rcm_tax_period' ? { ...entry, code: 'earliest' } : entry,
);

const issued: SelfInvoice = {
	id: 'si_1',
	number: 'SI/26-27/000001',
	status: 'issued',
	supplierId: 'sup_bose',
	supplierName: 'Bose Properties',
	supplierAddress: 'KB Basu Road, Barasat',
	supplierStateCode: '19',
	rule: {
		templateCode: 'RS-RCM',
		templateVersion: 1,
		key: 'shop_rent',
		name: 'Rent of the shop',
		code: '997212',
		ratePercent: 18,
		expenseRole: 'rent',
		source: '9/2024',
	},
	forMonth: '2026-06',
	receivedOn: '2026-06-01',
	date: '2026-07-10',
	taxOn: '2026-07-10',
	locationId: 'loc_bar',
	gstRegistrationId: 'reg_wb',
	placeOfSupply: '19',
	interState: false,
	taxableINR: 30_000,
	cgstINR: 2_700,
	sgstINR: 2_700,
	igstINR: 0,
	taxINR: 5_400,
	totalINR: 35_400,
	paidINR: 0,
	paymentVouchers: [],
	late: true,
	dueBy: null,
	journalVoucherId: 'jv_si',
	cancelReason: null,
	version: 1,
	createdAt: '2026-07-10T06:00:00.000Z',
	createdBy: null,
	updatedAt: '2026-07-10T06:00:00.000Z',
	updatedBy: null,
	issuedAt: '2026-07-10T06:00:00.000Z',
	issuedBy: null,
	cancelledAt: null,
	cancelledBy: null,
};

function build(options: { rules?: readonly TaxRuleEntry[]; filed?: string[]; start?: Partial<SelfInvoice> } = {}) {
	let kept: SelfInvoice = { ...issued, ...options.start };
	const vouchers = new Map<string, PaymentVoucher>();
	const post = vi.fn(async (_posting: { date: string }, ..._rest: unknown[]) => ({
		id: `jv_${post.mock.calls.length}`,
	}));
	const service = payingCash(
		new SelfInvoicesService(
			{
				get: async () => kept,
				save: async (next: SelfInvoice, expected: number) => {
					if (kept.version !== expected) throw new Error('self_invoice_changed');
					kept = { ...next, version: expected + 1 };
					return kept;
				},
			} as never,
			{
				get: async (id: string) => vouchers.get(id) ?? null,
				insert: async (v: PaymentVoucher, context: { made: string[] }) => {
					vouchers.set(v.id, v);
					context.made.push(v.id);
				},
				cancel: async (v: PaymentVoucher) => void vouchers.set(v.id, v),
				forDocument: async () => [...vouchers.values()],
			} as never,
			{} as never,
			{} as never,
			{} as never,
			{
				list: async () =>
					(options.filed ?? []).map(
						(month) =>
							({
								gstRegistrationId: 'reg_wb',
								returnType: 'GSTR-3B',
								month,
								months: [],
							}) as unknown as GstReturnFiling,
					),
			} as never,
			// A transaction that fails leaves nothing it wrote.
			{
				withTransaction: async (work: (context: { made: string[] }) => Promise<unknown>) => {
					const context = { made: [] as string[] };
					try {
						return await work(context);
					} catch (error) {
						for (const id of context.made) vouchers.delete(id);
						throw error;
					}
				},
			} as never,
			{
				issueMoney: async () => ({
					number: `PV/26-27/00000${vouchers.size + 1}`,
					paper: 'paymentVoucher',
					gstRegistrationId: 'reg_wb',
				}),
			} as never,
			{
				post,
				reverseByKey: async () => ({ id: 'jv_back' }),
				isSuperAdmin: async () => true,
				ledgerName: async () => null,
			} as never,
			{} as never,
			{
				ruleSetEntries: async (set: string) =>
					set === GST_LAW_SET ? GST_LAW.entries : (options.rules ?? EARLIEST),
			} as never,
			{ append: async () => undefined } as never,
			{} as never,
			{ list: async () => [] } as never,
			{} as never,
			{} as never,
			{} as never,
			NO_OPENINGS,
			undefined,
			undefined,
			dayChecks(),
		),
	);
	const pay = (paidOn: string, amountINR = 30_000) =>
		service.pay(
			'si_1',
			{ paidOn, amountINR, mode: 'cash', reference: null, version: kept.version } as never,
			owner,
			ISSUED_AT,
		);
	return { service, pay, post, vouchers, kept: () => kept };
}

describe('a self-invoice paid before it was made', () => {
	it.each([
		['today’s rule: the self-invoice’s own month', { rules: GST_RETURN_RULES.entries }, '2026-07-10'],
		['the earlier day, June’s return open', {}, '2026-06-25'],
		['the earlier day, June’s return filed: the first open one', { filed: ['2026-06'] }, '2026-07-10'],
		['the return holding its tax is filed already: it stays', { filed: ['2026-06', '2026-07'] }, '2026-07-10'],
	] as const)('%s', async (_name, options, taxOn) => {
		const s = build({ ...options, filed: 'filed' in options ? [...options.filed] : [] });
		const { invoice, voucher } = await s.pay('2026-06-25');
		// The payment stands on the day the money left, in the books and on its voucher.
		expect([voucher.date, s.post.mock.calls[0]?.[0].date]).toEqual(['2026-06-25', '2026-06-25']);
		expect([invoice.paidINR, invoice.taxOn, invoice.date]).toEqual([30_000, taxOn, '2026-07-10']);
	});

	it('refuses a day before the supply was received, or after today', async () => {
		await expect(build().pay('2026-05-31')).rejects.toMatchObject(dayRefusal('paid_before_received'));
		await expect(build().pay('2026-07-11')).rejects.toMatchObject(dayRefusal('paid_in_future'));
	});

	it('follows its payments: back to its own month when the early one is cancelled, never out of a filed return', async () => {
		const s = build();
		const { voucher } = await s.pay('2026-06-25', 10_000);
		await s.pay('2026-07-10', 5_000);
		expect(s.kept().taxOn).toBe('2026-06-25');
		await s.service.cancelPaymentVoucher(voucher.id, { reason: 'wrong bank' } as never, owner, ISSUED_AT);
		expect([s.kept().paidINR, s.kept().taxOn]).toEqual([5_000, '2026-07-10']);
		const filed = build({ filed: ['2026-06'], start: { taxOn: '2026-06-25' } });
		await filed.pay('2026-07-10', 5_000);
		expect(filed.kept().taxOn).toBe('2026-06-25');
	});

	it('counts the day of a set-off that settled part of it, while the set-off stands', async () => {
		const setOff = { setOffId: 'so_1', number: 'JV/26-27/000009', date: '2026-06-20', amountINR: 1_000 };
		const undone = {
			on: '2026-07-01',
			reason: 'Wrong day',
			at: '2026-07-01T06:00:00.000Z',
			by: null,
			number: null,
		};
		const start = (over: object) => ({ paidINR: 1_000, businessSetOffs: [{ ...setOff, ...over }] });
		const s = build({ start: start({}) });
		const { voucher } = await s.pay('2026-06-25', 10_000);
		expect(s.kept().taxOn).toBe('2026-06-20');
		await s.service.cancelPaymentVoucher(voucher.id, { reason: 'wrong bank' } as never, owner, ISSUED_AT);
		expect([s.kept().paidINR, s.kept().taxOn]).toEqual([1_000, '2026-06-20']);
		const back = build({ start: start({ undone }) });
		await back.pay('2026-06-25', 10_000);
		expect(back.kept().taxOn).toBe('2026-06-25');
	});

	it('two clicks at once pay it once', async () => {
		const s = build();
		const done = await Promise.allSettled([s.pay('2026-06-25', 10_000), s.pay('2026-06-25', 10_000)]);
		expect(done.map((one) => one.status).sort()).toEqual(['fulfilled', 'rejected']);
		expect([s.kept().paidINR, s.vouchers.size]).toEqual([10_000, 1]);
	});
});
