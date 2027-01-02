import { describe, expect, it, vi } from 'vitest';

import { PurchaseEntriesService } from '../src/purchasing/purchase-entries.service';
import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';

/**
 * TDS deducted with a payment (brief 26 B2): worked out before the payment and kept in its own transaction; what is
 * paid and what is deducted together settle the bill, and together may not pass what is owed.
 */

const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
const now = new Date('2026-11-25T06:00:00.000Z');
const contractor = { key: 'contractor_payment', baseINR: 30_000 };

function tdsService(amountINR: number) {
	const keep = vi.fn(async (..._args: unknown[]) => ({}));
	return { keep, tds: { prepare: vi.fn(async () => ({ amountINR, keep })), reverse: vi.fn() } };
}

describe('a self-invoice paid with TDS (B2)', () => {
	/** ₹30,000 for transport, nothing paid yet. */
	const INVOICE = {
		id: 'si_1',
		status: 'issued',
		version: 2,
		supplierId: 'sup_transport',
		supplierName: 'Raju Transport',
		supplierAddress: 'Barasat',
		number: 'SI/26-27/000003',
		date: '2026-11-10',
		locationId: 'loc_bar',
		taxableINR: 30_000,
		taxINR: 1_500,
		paidINR: 0,
		rule: { name: 'Goods transport' },
		paymentVouchers: [],
	};
	function build(withTds: { tds: unknown } | null) {
		const invoices = {
			get: async () => INVOICE,
			save: vi.fn(async (next: unknown, _version: number, _context?: unknown) => next),
		};
		const vouchers = { insert: vi.fn(async () => undefined), forDocument: vi.fn(async () => []) };
		const ledger = {
			chart: async () => ({
				groups: [{ id: 'g_bank', parentId: null, systemKey: 'bank_accounts' }],
				ledgers: [{ id: 'led_hdfc', groupId: 'g_bank', active: true }],
			}),
			post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: 'jv_pay' })),
			ledgerName: async (id: string | null) => (id ? `${id} by name` : null),
		};
		const unused = {} as never;
		const service = new SelfInvoicesService(
			invoices as never,
			vouchers as never,
			unused,
			unused,
			unused,
			{ list: async () => [] } as never,
			{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
			{
				issueMoney: async () => ({
					number: 'PV/26-27/000020',
					paper: 'paymentVoucher',
					gstRegistrationId: 'reg_wb',
				}),
			} as never,
			ledger as never,
			unused,
			{ ruleSetEntries: async () => [] } as never,
			{ append: vi.fn(async () => undefined) } as never,
			unused,
			{ list: async () => [] } as never,
			unused,
			unused,
			unused,
			unused,
			...(withTds ? [withTds.tds as never] : []),
		);
		return { service, invoices, ledger };
	}
	const pay = (amountINR: number) =>
		({
			amountINR,
			paidOn: '2026-11-20',
			mode: 'bank_transfer',
			reference: null,
			paidFromLedgerId: null,
			version: 2,
			tds: contractor,
		}) as never;
	const owner = { userId: 'adm_owner', permissions: [] } as never;

	it('deducts the TDS, keeps it with the voucher, and settles the self-invoice with both', async () => {
		const { keep, tds } = tdsService(3_000);
		const { service, invoices, ledger } = build({ tds });
		const { voucher } = await service.pay('si_1', pay(27_000), owner, now);
		expect(tds.prepare).toHaveBeenCalledWith(contractor, 'sup_transport', '2026-11-20');
		expect((ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toEqual([
			{ ledger: { role: 'creditors_control' }, debitPaise: 30_000_00, locationId: 'loc_bar' },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 27_000_00, locationId: 'loc_bar' },
			{ ledger: { role: 'tds_payable' }, creditPaise: 3_000_00, locationId: 'loc_bar' },
		]);
		expect(voucher.tdsINR).toBe(3_000);
		expect(keep).toHaveBeenCalledWith(
			{ type: 'selfInvoicePayment', id: voucher.id, number: 'PV/26-27/000020' },
			'adm_owner',
			{ session: 'tx' },
		);
		expect(invoices.save.mock.calls[0]?.[0]).toMatchObject({ paidINR: 30_000 });
	});

	it('refuses more than is owed with the TDS counted, and TDS without the TDS service', async () => {
		const { tds } = tdsService(3_000);
		expect(await build({ tds }).service.pay('si_1', pay(27_001), owner, now).catch(code)).toBe('overpayment');
		expect(await build(null).service.pay('si_1', pay(27_000), owner, now).catch(code)).toBe('tds_unavailable');
	});
});

describe('a purchase entry’s payment with TDS (B2)', () => {
	/** A posted bill of ₹50,000, nothing paid yet. */
	const ENTRY = {
		id: 'pe_1',
		status: 'posted',
		supplierId: 'sup_sen',
		supplierName: 'Sen Fabrics',
		number: 'PE/26-27/000004',
		totals: { totalINR: 50_000 },
		paidINR: 0,
		creditedINR: 0,
		postedBy: 'adm_other',
		version: 3,
	};
	function build(withTds: { tds: unknown } | null) {
		const entries = {
			findById: async () => ENTRY,
			save: vi.fn(async (_next: unknown, _version: number, _context?: unknown) => 4),
		};
		const payments = {
			findById: async () => ({
				id: 'pay_1',
				purchaseEntryId: 'pe_1',
				amountINR: 45_000,
				tdsINR: 5_000,
				paidOn: '2026-11-20',
				reversedAt: null,
			}),
			save: vi.fn(async (_payment: unknown, _context?: unknown) => undefined),
		};
		const books = {
			supplierPaymentReversed: vi.fn(async () => null),
			supplierPaid: vi.fn(async (..._args: unknown[]) => undefined),
			supplierBank: vi.fn(async () => null),
		};
		const support = {
			today: () => '2026-11-25',
			settings: async () => ({ stepRules: { paymentByDifferentPerson: false } }),
			stepRoleProblem: async () => null,
			guardStale: async <T>(work: () => Promise<T>) => work(),
			inTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
			adding: async <T>(_kind: string, work: (context: unknown) => Promise<T>) => work({ session: 'tx' }),
			record: vi.fn(async () => undefined),
			nameOf: async () => 'Rina',
		};
		const unused = {} as never;
		const service = new PurchaseEntriesService(
			entries as never,
			unused,
			unused,
			payments as never,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			unused,
			support as never,
			books as never,
			unused,
			null,
			(withTds?.tds ?? null) as never,
			null,
			null,
			null,
			null,
			null,
			null,
			// The payment was recorded without a voucher of its own.
			{ forDocument: async () => [] } as never,
		);
		return { service, entries, payments, books };
	}
	const pay = (amountINR: number) =>
		({
			amountINR,
			paidOn: '2026-11-20',
			mode: 'bank_transfer',
			reference: 'UTR 77',
			proofAssetId: null,
			tds: { key: 'contractor_payment', baseINR: 50_000 },
		}) as never;

	it('keeps the TDS with the payment and settles the bill with what is paid and deducted', async () => {
		const { keep, tds } = tdsService(5_000);
		const { service, entries, payments, books } = build({ tds });
		const paid = await service.recordPayment('pe_1', pay(45_000), 'adm_acc');
		expect(tds.prepare).toHaveBeenCalledWith(
			{ key: 'contractor_payment', baseINR: 50_000 },
			'sup_sen',
			'2026-11-20',
		);
		const [payment] = payments.save.mock.calls[0] as unknown as [{ id: string; amountINR: number; tdsINR: number }];
		expect([payment.amountINR, payment.tdsINR]).toEqual([45_000, 5_000]);
		expect(keep).toHaveBeenCalledWith(
			{ type: 'supplierPayment', id: payment.id, number: 'PE/26-27/000004' },
			'adm_acc',
			{ session: 'tx' },
		);
		expect(books.supplierPaid).toHaveBeenCalledWith(payment, ENTRY, { session: 'tx' }, 'adm_acc', {
			bookOn: null,
			mayPostWhenClosed: false,
			stamp: null,
		});
		expect(entries.save.mock.calls[0]?.[0]).toMatchObject({ paidINR: 50_000, paymentStatus: 'paid' });
		expect(paid).toMatchObject({ paidINR: 50_000, version: 4 });
	});

	it('takes the deduction back with a payment reversed, saying when, by whom and why', async () => {
		const { tds } = tdsService(5_000);
		const { service, payments } = build({ tds });
		await service.reversePayment('pe_1', 'pay_1', 'Bounced', 'adm_acc');
		const [reversed] = payments.save.mock.calls[0] as unknown as [{ reversedAt: string }];
		expect(tds.reverse).toHaveBeenCalledExactlyOnceWith(
			'supplierPayment',
			'pay_1',
			{ at: reversed.reversedAt, by: 'adm_acc', reason: 'Bounced' },
			{ session: 'tx' },
		);
	});

	it('refuses more than is left with the TDS counted, and TDS without the TDS service', async () => {
		const { tds } = tdsService(5_000);
		expect(await build({ tds }).service.recordPayment('pe_1', pay(45_001), 'adm_acc').catch(code)).toBe(
			'overpayment',
		);
		expect(await build(null).service.recordPayment('pe_1', pay(45_000), 'adm_acc').catch(code)).toBe(
			'tds_unavailable',
		);
	});
});
