import { ConflictException, NotFoundException } from '@nestjs/common';
import { ExpenseBill, PaymentVoucher } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SelfInvoicesService } from '../src/self-invoices/self-invoices.service';
import { NO_OPENINGS, paidAheadOf } from './no-openings';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('si_problem_', 'pur_problem_', 'eb_problem_', 'location_problem_');

/**
 * Cancelling an expense bill's payment voucher (brief 25 EB2): the payment is reversed as any voucher's is, and the
 * bill is owed that much again, the voucher dropped from it; no self-invoice is read.
 */

const at = '2026-11-25T10:00:00.000Z';
const now = new Date(at);
const owner = { userId: 'adm_owner', permissions: ['accounts.lock'] } as never;
const refusal = (code: string) => ({ response: { message: code } });

const voucher = (over: Partial<PaymentVoucher> = {}) =>
	PaymentVoucher.parse({
		id: 'pv_11',
		number: 'PV/26-27/000011',
		date: '2026-11-24',
		supplierId: 'sup_wb',
		payeeName: 'Kolkata Rentals',
		payeeAddress: '',
		against: { kind: 'expenseBill', id: 'eb_1', number: 'EB/26-27/000003', detail: 'Shop rent, November' },
		amountINR: 13_600,
		mode: 'bank_transfer',
		reference: null,
		paidFromLedgerId: 'led_hdfc',
		reverseChargeTaxINR: null,
		supplierPaymentId: null,
		journalVoucherId: 'jv_2',
		locationId: 'loc_bar',
		createdAt: '2026-11-24T06:00:00.000Z',
		createdBy: 'adm_ca',
		...over,
	});
/** Paid in full by two vouchers: ₹10,000 and ₹13,600. */
const BILL = ExpenseBill.parse({
	supplierId: 'sup_wb',
	supplierName: 'Kolkata Rentals',
	billNumber: 'KR/1123',
	billDate: '2026-11-20',
	locationId: 'loc_bar',
	lines: [{ expenseLedgerId: 'led_rent', what: 'Shop rent, November', taxableINR: 20_000, gstRatePct: 18 }],
	id: 'eb_1',
	number: 'EB/26-27/000003',
	status: 'posted',
	interState: false,
	taxableINR: 20_000,
	cgstINR: 1_800,
	sgstINR: 1_800,
	igstINR: 0,
	blockedTaxINR: 0,
	totalINR: 23_600,
	paidINR: 23_600,
	paymentVouchers: [
		{ id: 'pv_10', number: 'PV/26-27/000010' },
		{ id: 'pv_11', number: 'PV/26-27/000011' },
	],
	createdAt: '2026-11-20T06:00:00.000Z',
	updatedAt: '2026-11-24T06:00:00.000Z',
	version: 4,
});

function build(
	options: {
		voucher?: PaymentVoucher;
		bill?: ExpenseBill | null;
		saveFails?: unknown;
		invoice?: Record<string, unknown>;
		tds?: boolean;
	} = {},
) {
	const invoices = {
		get: vi.fn(async () => options.invoice ?? null),
		save: vi.fn(async (next: unknown, _version: number, _context?: unknown) => next),
	};
	const tds = { prepare: vi.fn(), reverse: vi.fn(async (..._args: unknown[]) => undefined) };
	const vouchers = {
		get: async () => options.voucher ?? voucher(),
		cancel: vi.fn(async (_next: PaymentVoucher, _context?: unknown) => undefined),
	};
	const expenseBills = {
		get: vi.fn(async () => (options.bill === undefined ? BILL : options.bill)),
		save: vi.fn(async (next: ExpenseBill, _version: number, _context?: unknown) => {
			if (options.saveFails !== undefined) throw options.saveFails;
			return next;
		}),
	};
	const ledger = {
		isSuperAdmin: async () => true,
		// The ledger turns round the voucher posted under a key, line for line.
		reverseByKey: vi.fn(async (_key: string, _write: unknown, _context: unknown, _by: string | null) => ({
			id: 'jv_undo',
		})),
	};
	const log = { append: vi.fn(async () => undefined) };
	const unused = {} as never;
	const service = new SelfInvoicesService(
		invoices as never,
		vouchers as never,
		unused,
		unused,
		unused,
		unused,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		unused,
		ledger as never,
		unused,
		unused,
		log as never,
		unused,
		{ list: async () => [] } as never,
		expenseBills as never,
		paidAheadOf(vouchers, expenseBills),
		NO_OPENINGS,
		NO_OPENINGS,
		...(options.tds ? [tds as never] : []),
	);
	return { service, invoices, vouchers, expenseBills, ledger, log, tds };
}
const cancel = (service: SelfInvoicesService) =>
	service.cancelPaymentVoucher('pv_11', { reason: 'Paid twice' }, owner, now);

describe('cancelling an expense bill’s payment voucher (EB2)', () => {
	it('reverses the payment and leaves the bill owed that much again, without the voucher', async () => {
		const { service, invoices, vouchers, expenseBills, ledger, log } = build();
		const cancelled = await cancel(service);
		expect(invoices.get).not.toHaveBeenCalled();
		expect(ledger.reverseByKey.mock.calls).toEqual([
			[
				'paymentVoucher:pv_11',
				{
					date: '2026-11-25',
					reason: 'Cancelled payment voucher PV/26-27/000011 · Paid twice',
					idempotencyKey: 'paymentVoucher:pv_11:cancel',
				},
				{ session: 'tx' },
				'adm_owner',
			],
		]);
		expect(cancelled).toMatchObject({
			status: 'cancelled',
			reversalVoucherId: 'jv_undo',
			cancelReason: 'Paid twice',
		});
		expect(vouchers.cancel).toHaveBeenCalledWith(cancelled, { session: 'tx' });
		expect(expenseBills.get).toHaveBeenCalledWith('eb_1');
		expect(expenseBills.save).toHaveBeenCalledWith(
			{
				...BILL,
				paidINR: 10_000,
				paymentVouchers: [{ id: 'pv_10', number: 'PV/26-27/000010' }],
				updatedAt: at,
			},
			4,
			{ session: 'tx' },
		);
		expect(log.append).toHaveBeenCalledWith(
			'adm_owner',
			'paymentVoucher.cancel',
			'paymentVoucher',
			'pv_11',
			[{ field: 'status', before: 'paid', after: 'cancelled' }],
			{ reason: 'Paid twice' },
			{ session: 'tx' },
		);
	});

	/*
	 * R5-09: a payment settles the bill by the foreign money at the bill's own rate; the bank or card may take more or
	 * less, and the difference is on the voucher. Cancelled, all it settled is owed again. Hand-worked: USD 100 at ₹80.
	 */
	it.each([
		['the card took ₹300 more', { amountINR: 8_300, exchangeINR: -300 }, 8_000, 0],
		['the card took ₹100 less', { amountINR: 7_900, exchangeINR: 100 }, 8_000, 0],
		['the card took the same', { amountINR: 8_000, exchangeINR: 0 }, 8_000, 0],
		['USD 40 of it, ₹120 more, the rest still paid', { amountINR: 3_320, exchangeINR: -120 }, 8_000, 4_800],
		['USD 0.01 of it, one paisa less', { amountINR: 0.79, exchangeINR: 0.01 }, 8_000, 7_999.2],
	])('gives back what a payment abroad settled: %s', async (_how, paid, paidINR, left) => {
		const { service, expenseBills } = build({
			bill: { ...BILL, currency: 'USD', foreignTotal: 100, rateINR: 80, totalINR: 8_000, paidINR },
			voucher: voucher({ ...paid, foreign: { currency: 'USD', amount: 100, rateINR: 80 } }),
		});
		await cancel(service);
		const saved = expenseBills.save.mock.calls[0]?.[0] as ExpenseBill;
		expect(saved.paidINR).toBe(left);
		// A value the bill's own shape takes: never below nothing.
		expect(ExpenseBill.parse(saved).paidINR).toBe(left);
	});

	it('refuses when the bill is gone or changed meanwhile, and passes any other failure on', async () => {
		await expect(cancel(build({ bill: null }).service)).rejects.toBeInstanceOf(NotFoundException);
		await expect(cancel(build({ bill: null }).service)).rejects.toMatchObject(refusal('expense_bill_not_found'));
		const changed = new Error('expense_bill_changed');
		await expect(cancel(build({ saveFails: changed }).service)).rejects.toBeInstanceOf(ConflictException);
		await expect(cancel(build({ saveFails: changed }).service)).rejects.toMatchObject(
			refusal('expense_bill_changed'),
		);
		const diskFull = new Error('disk full');
		await expect(cancel(build({ saveFails: diskFull }).service)).rejects.toBe(diskFull);
		await expect(cancel(build({ saveFails: 'odd' }).service)).rejects.toBe('odd');
	});
});

describe('a cancelled voucher’s TDS (B2)', () => {
	/** Kept with the deduction: a quarter whose return was filed lists it for the correction, with who undid it and why. */
	const UNDONE = { at, by: 'adm_owner', reason: 'Paid twice' };

	it('takes an expense bill’s deduction back, and owes the bill what was paid and deducted', async () => {
		const { service, tds, expenseBills } = build({ tds: true, voucher: voucher({ tdsINR: 1_000 }) });
		await cancel(service);
		expect(tds.reverse).toHaveBeenCalledWith('expenseBillPayment', 'pv_11', UNDONE, { session: 'tx' });
		expect(expenseBills.save.mock.calls[0]?.[0]).toMatchObject({ paidINR: 9_000 });
	});

	it('takes a self-invoice’s deduction back, and owes the self-invoice what was paid and deducted', async () => {
		const invoice = {
			id: 'si_1',
			number: 'SI/26-27/000003',
			paidINR: 15_000,
			version: 2,
			paymentVouchers: [{ id: 'pv_11', number: 'PV/26-27/000011' }],
		};
		const { service, tds, invoices } = build({
			tds: true,
			invoice,
			voucher: voucher({
				tdsINR: 1_400,
				against: { kind: 'selfInvoice', id: 'si_1', number: 'SI/26-27/000003', detail: 'Transport' },
			}),
		});
		await cancel(service);
		expect(tds.reverse).toHaveBeenCalledWith('selfInvoicePayment', 'pv_11', UNDONE, { session: 'tx' });
		expect(invoices.save).toHaveBeenCalledWith(
			expect.objectContaining({ paidINR: 0, paymentVouchers: [], updatedBy: 'adm_owner' }),
			2,
			{ session: 'tx' },
		);
	});
});
