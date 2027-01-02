import { describe, expect, it, vi } from 'vitest';

import { PersistenceModule } from '../src/infra/persistence.module';
import { DEBIT_NOTE_REPOSITORY, PAYMENT_DISPUTE_REPOSITORY } from '../src/infra/tokens';
import { BooksPostingService } from '../src/ledger/books-posting';

/** Receipts and purchases in the books, inline (Postings and Convert brief P1–P3, AP-D2). */

interface Line {
	ledgerId: string;
	locationId: string;
	debitPaise: number;
	creditPaise: number;
}

const landingNone: Record<string, string | null> = {
	receivedByGateway: null,
	receivedByUpi: null,
	receivedByBank: null,
	cashOnDelivery: null,
	paidByBank: null,
	paidInCash: null,
	updatedAt: null,
	updatedBy: null,
};
const landingSet = { ...landingNone, receivedByBank: 'led_hdfc', paidByBank: 'led_hdfc', receivedByUpi: 'led_hdfc' };

function setup(
	options: {
		landing?: Record<string, string | null>;
		locations?: unknown[];
		invoices?: { id: string; status: string }[];
		vouchers?: Record<string, { lines: Line[]; reversedById?: string }>;
		advancesLedgers?: unknown[];
		postFails?: Error;
		notSetUp?: boolean;
		/** Brief 26 revision 8: Settings › Payment method as stored (null: none stored). */
		routing?: unknown;
		noSite?: boolean;
		/** The order's payment disputes (left out: no dispute repository, as before 30 Nov). */
		disputes?: { id: string }[];
		/** The order's debit notes (left out: no debit note repository). */
		debitNotes?: { id: string }[];
		/** Revision 9: where a payment method row's payment lands (left out: no payment methods). */
		landingFor?: (methodId: unknown, instrumentId: unknown) => { id: string } | null;
		/** Revision 9 (F7): books set up before Money on its way to the bank arrived. */
		groupMissing?: boolean;
		/** The day the books start. */
		booksStartOn?: string;
	} = {},
) {
	const vouchers = new Map(Object.entries(options.vouchers ?? {}));
	const ledger = {
		post: vi.fn(async (request: { idempotencyKey: string; lines: unknown[] }) => {
			if (options.postFails) throw options.postFails;
			return { id: `jv_${request.idempotencyKey}`, number: 'JV/26-27/000013', lines: request.lines };
		}),
		voucherByKey: vi.fn(async (key: string) => vouchers.get(key) ?? null),
		/** The ledger's linked reversal (`ledger.persistence` proves it): nothing for a document that never posted. */
		reverseByKey: vi.fn(async (key: string, write: { idempotencyKey: string }) =>
			vouchers.has(key) ? { id: `jv_${write.idempotencyKey}`, number: 'JV/26-27/000013' } : null,
		),
		ensureRoleLedger: vi.fn(async (role: string, _name?: string, group?: string) => {
			if (options.groupMissing && group === 'money_on_its_way') throw new Error('books_not_set_up');
			return `led_role_${role}`;
		}),
		beforeBooks: vi.fn(async (day: string) => day < (options.booksStartOn ?? '')),
		chart: vi.fn(async () => ({
			groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			ledgers: options.advancesLedgers ?? [{ id: 'led_adv', systemKey: 'customer_advances', active: true }],
		})),
	};
	const service = new BooksPostingService(
		ledger as never,
		{ get: async () => options.landing ?? landingSet } as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		{ listForOrder: async () => options.invoices ?? [] } as never,
		{ listByOrder: async () => [{ id: 'pay_1' }, { id: 'pay_2' }] } as never,
		{ listForOrder: async () => [{ id: 'rf_1' }] } as never,
		{ booksSetUp: async () => !options.notSetUp } as never,
		(options.noSite ? undefined : { get: async () => options.routing ?? null }) as never,
		(options.disputes ? { listForOrder: async () => options.disputes } : undefined) as never,
		(options.debitNotes ? { listForOrder: async () => options.debitNotes } : undefined) as never,
		(options.landingFor
			? { landingFor: vi.fn(async (m: unknown, i: unknown) => options.landingFor?.(m, i)) }
			: undefined) as never,
	);
	const posted = () => ledger.post.mock.calls.map(([request]) => request);
	return { service, ledger, posted };
}

const ctx = {} as never;
const entry = {
	id: 'pe_1',
	number: 'PE/26-27/000004',
	supplierName: 'Bose Textiles',
	billNumber: 'B-77',
	itcClaimable: true,
	goodsReceivedOn: '2026-08-05',
	postedAt: '2026-11-24T05:00:00.000Z',
	voidedAt: '2026-11-25T05:00:00.000Z',
	totals: { taxableINR: 1_000, cgstINR: 25, sgstINR: 25, igstINR: 0, totalINR: 1_050 },
} as never;

describe('before the books are set up', () => {
	it('saves documents without posting: Post them catches them up later', async () => {
		const { service, ledger } = setup({ notSetUp: true, landing: landingNone, locations: [] });
		const order = { id: 'ord_1', orderNumber: 'ST-1', shipsFromLocationId: null };
		const results = await Promise.all([
			service.purchaseEntryPosted(entry, ctx, null),
			service.purchaseEntryVoided(entry, ctx, null),
			service.supplierPaid({ id: 'p', mode: 'upi' } as never, entry, ctx, null),
			service.supplierPaymentReversed({ id: 'p' } as never, ctx, null),
			service.purchaseReturnSent({ id: 'r' } as never, true, ctx, null),
			service.purchaseReturnSettled({ id: 'r' } as never, { how: 'refund' } as never, ctx, null),
			service.paymentReceived({ id: 'p', state: 'received', method: 'bankTransfer' } as never, order, ctx, null),
			service.paymentUndone({ id: 'p' } as never, '2026-11-24', ctx, null),
			service.businessReceipt(
				{ id: 'r', number: null, businessName: 'B' },
				{ method: 'upi', amountINR: 1, receivedOn: '2026-11-24' },
				ctx,
				null,
			),
		]);
		expect(results.every((result) => result === null)).toBe(true);
		expect(ledger.post).not.toHaveBeenCalled();
	});
});

describe('purchases in the books', () => {
	it('posts a purchase entry as stock and input tax against the supplier, on the day the goods came in', async () => {
		const { service, posted } = setup();
		await service.purchaseEntryPosted(entry, ctx, 'adm_1');
		// Entered on 24 Nov for goods received on 5 Aug: the books show August.
		expect(posted()[0]).toMatchObject({
			date: '2026-08-05',
			idempotencyKey: 'purchaseEntry:pe_1',
			source: { type: 'purchaseEntry', id: 'pe_1', number: 'PE/26-27/000004' },
			lines: [
				{ ledger: { role: 'stock_in_hand' }, debitPaise: 100_000, locationId: 'loc_wh' },
				{ ledger: { role: 'input_cgst' }, debitPaise: 2_500, locationId: 'loc_wh' },
				{ ledger: { role: 'input_sgst' }, debitPaise: 2_500, locationId: 'loc_wh' },
				{ ledger: { role: 'creditors_control' }, creditPaise: 105_000, locationId: 'loc_wh' },
			],
		});
		const blocked = setup();
		await blocked.service.purchaseEntryPosted(
			{ ...(entry as object), itcClaimable: false, postedAt: null } as never,
			ctx,
			null,
		);
		expect(blocked.posted()[0]?.lines[0]).toMatchObject({ ledger: { role: 'stock_in_hand' }, debitPaise: 105_000 });
	});

	it('refuses in words when the books have no stock location', async () => {
		const { service } = setup({ locations: [] });
		await expect(service.purchaseEntryPosted(entry, ctx, null)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'books_need_a_location' })] },
		});
	});

	it('reverses what an entry posted when it is voided, and nothing when it never posted', async () => {
		const undone = async (vouchers: Record<string, { lines: Line[] }>) => {
			const { service, ledger } = setup({ vouchers });
			const voucher = await service.purchaseEntryVoided(entry, ctx, 'adm_1');
			return { voucher, ledger };
		};
		const { voucher, ledger } = await undone({ 'purchaseEntry:pe_1': { lines: [] } });
		expect(voucher).toMatchObject({ id: 'jv_purchaseEntry:pe_1:void' });
		expect(ledger.reverseByKey).toHaveBeenCalledWith(
			'purchaseEntry:pe_1',
			expect.objectContaining({ date: '2026-11-25', idempotencyKey: 'purchaseEntry:pe_1:void' }),
			ctx,
			'adm_1',
		);
		// Its credit written off as time-barred before: that journal goes back with it, under a key of its own.
		const lapsed = await undone({
			'purchaseEntry:pe_1': { lines: [] },
			'gstLapsedCredit:purchase:pe_1': { lines: [] },
		});
		expect(lapsed.ledger.reverseByKey.mock.calls.map(([key, write]) => [key, write.idempotencyKey])).toEqual([
			['gstLapsedCredit:purchase:pe_1', 'gstLapsedCredit:purchase:pe_1:void'],
			['purchaseEntry:pe_1', 'purchaseEntry:pe_1:void'],
		]);
		const never = setup();
		expect(
			await never.service.purchaseEntryVoided({ ...(entry as object), voidedAt: null } as never, ctx, null),
		).toBeNull();
		expect(never.ledger.post).not.toHaveBeenCalled();
	});

	it('pays a supplier from the bank or cash set, refuses a bank payment with no bank set, and reverses a payment', async () => {
		const payment = {
			id: 'pay_9',
			amountINR: 500,
			mode: 'upi',
			paidOn: '2026-11-24',
			reversedAt: '2026-11-26T05:00:00.000Z',
		} as never;
		const { service, posted } = setup();
		await service.supplierPaid(payment, entry, ctx, 'adm_1');
		expect(posted()[0]).toMatchObject({
			date: '2026-11-24',
			idempotencyKey: 'supplierPayment:pay_9',
			lines: [
				{ ledger: { role: 'creditors_control' }, debitPaise: 50_000 },
				{ ledger: { id: 'led_hdfc' }, creditPaise: 50_000 },
			],
		});
		const cash = setup({ landing: landingNone });
		await cash.service.supplierPaid({ ...(payment as object), mode: 'cash' } as never, entry, ctx, null);
		expect(cash.posted()[0]?.lines[1]).toMatchObject({ ledger: { role: 'cash' } });
		await expect(cash.service.supplierPaid(payment, entry, ctx, null)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'money_lands_not_set:paid_by_bank' })] },
		});
		const reversing = setup({
			vouchers: {
				'supplierPayment:pay_9': {
					lines: [{ ledgerId: 'led_cred', locationId: 'loc_wh', debitPaise: 50_000, creditPaise: 0 }],
				},
			},
		});
		await reversing.service.supplierPaymentReversed(payment, ctx, null);
		expect(reversing.ledger.reverseByKey).toHaveBeenCalledWith(
			'supplierPayment:pay_9',
			expect.objectContaining({ date: '2026-11-26', idempotencyKey: 'supplierPayment:pay_9:reversed' }),
			ctx,
			null,
		);
		expect(
			await setup().service.supplierPaymentReversed(
				{ ...(payment as object), reversedAt: null } as never,
				ctx,
				null,
			),
		).toBeNull();
	});

	it('takes the bank a payment or a refund names, else the only one, and never guesses between two', async () => {
		const bank = (id: string, active = true) => ({ id, groupId: 'g_bank', active });
		const two = setup({ advancesLedgers: [bank('led_hdfc'), bank('led_sbi'), bank('led_old', false)] });
		expect(await two.service.supplierBank('led_sbi')).toBe('led_sbi');
		const why = (problem: string) => ({ response: { message: problem } });
		await expect(two.service.supplierBank(null)).rejects.toMatchObject(why('payment_choose_bank_ledger'));
		await expect(two.service.supplierBank('led_old')).rejects.toMatchObject(why('payment_needs_a_bank_ledger'));
		expect(await setup({ advancesLedgers: [bank('led_hdfc')] }).service.supplierBank(undefined)).toBe('led_hdfc');
		// No bank in the books: none is kept, and the posting says what is missing. A bank named all the same is refused.
		expect(await setup().service.supplierBank(null)).toBeNull();
		await expect(setup().service.supplierBank('led_x')).rejects.toMatchObject(why('payment_needs_a_bank_ledger'));
		expect(await setup({ notSetUp: true }).service.supplierBank('led_sbi')).toBeNull();
		// ₹4,000 of a bill from SBI, and ₹210 back into it: SBI moves, HDFC (the bank set) doesn't.
		const paid = {
			id: 'pay_s',
			amountINR: 4_000,
			mode: 'cheque',
			paidOn: '2026-11-24',
			paidFromLedgerId: 'led_sbi',
		};
		await two.service.supplierPaid(paid as never, entry, ctx, null);
		await two.service.purchaseReturnSettled(
			{ id: 'prt_1', number: 'PR/1', supplierName: 'Bose Textiles' },
			{ id: 'prs_1', how: 'refund', amountINR: 210, date: '2026-11-28', receivedInLedgerId: 'led_sbi' } as never,
			ctx,
			null,
		);
		expect(two.posted().map(({ lines }) => lines)).toMatchObject([
			[{ debitPaise: 400_000 }, { ledger: { id: 'led_sbi' }, creditPaise: 400_000 }],
			[{ ledger: { id: 'led_sbi' }, debitPaise: 21_000 }, { creditPaise: 21_000 }],
		]);
	});

	it('posts a debit note on sending, and only a refund among its settlements', async () => {
		const doc = {
			id: 'prt_1',
			number: 'DN/26-27/000002',
			supplierName: 'Bose Textiles',
			taxableINR: 200,
			cgstINR: 5,
			sgstINR: 5,
			igstINR: 0,
			totalINR: 210,
			sentAt: '2026-11-24T06:00:00.000Z',
		} as never;
		const { service, posted } = setup();
		await service.purchaseReturnSent(doc, true, ctx, 'adm_1');
		expect(posted()[0]).toMatchObject({
			idempotencyKey: 'purchaseReturn:prt_1',
			lines: [
				{ ledger: { role: 'stock_in_hand' }, creditPaise: 20_000 },
				{ ledger: { role: 'input_cgst' }, creditPaise: 500 },
				{ ledger: { role: 'input_sgst' }, creditPaise: 500 },
				{ ledger: { role: 'creditors_control' }, debitPaise: 21_000 },
			],
		});
		await service.purchaseReturnSent({ ...(doc as object), sentAt: null } as never, false, ctx, null);
		expect(posted()[1]?.lines[0]).toMatchObject({ ledger: { role: 'stock_in_hand' }, creditPaise: 21_000 });
		const settlement = { id: 'prs_1', how: 'refund', amountINR: 210, date: '2026-11-28' } as never;
		await service.purchaseReturnSettled(doc, settlement, ctx, null);
		expect(posted()[2]).toMatchObject({
			date: '2026-11-28',
			idempotencyKey: 'purchaseReturn:prt_1:refund:prs_1',
			lines: [
				{ ledger: { id: 'led_hdfc' }, debitPaise: 21_000 },
				{ ledger: { role: 'creditors_control' }, creditPaise: 21_000 },
			],
		});
		expect(
			await service.purchaseReturnSettled(
				doc,
				{ ...(settlement as object), how: 'credit_note' } as never,
				ctx,
				null,
			),
		).toBeNull();
		expect(posted()).toHaveLength(3);
	});
});

describe('purchases and adjustments booked at their own location (§1, 7 Dec 2026)', () => {
	it('books an entry at Received at, a debit note and its refund at Sent from, a write-off where it happened', async () => {
		const { service, posted } = setup();
		await service.purchaseEntryPosted({ ...(entry as object), locationId: 'loc_aga' } as never, ctx, null);
		const doc = {
			id: 'prt_2',
			number: 'DN/26-27/000003',
			supplierName: 'Bose Textiles',
			taxableINR: 100,
			cgstINR: 0,
			sgstINR: 0,
			igstINR: 5,
			totalINR: 105,
			sentAt: '2026-11-24T06:00:00.000Z',
			locationId: 'loc_aga',
		} as never;
		await service.purchaseReturnSent(doc, true, ctx, null);
		await service.purchaseReturnSettled(
			doc,
			{ id: 'prs_2', how: 'refund', amountINR: 105, date: '2026-11-28' } as never,
			ctx,
			null,
		);
		await service.stockAdjusted(
			{
				id: 'sa_2',
				number: 'SA/26-27/0005',
				action: 'remove',
				outcome: 'writtenOff',
				reasonCode: 'damage',
				valueINR: 100,
				inputTaxINR: 5,
				at: '2026-11-22T06:00:00.000Z',
				locationId: 'loc_aga',
			},
			ctx,
			null,
		);
		const places = posted().map((request) => [
			...new Set((request.lines as { locationId: string }[]).map((line) => line.locationId)),
		]);
		expect(places).toEqual([['loc_aga'], ['loc_aga'], ['loc_aga'], ['loc_aga']]);
	});
});

describe('receipts in the books', () => {
	const order = { id: 'ord_1', orderNumber: 'ST-2611-482190', shipsFromLocationId: 'loc_shop' };
	const payment = {
		id: 'pay_1',
		method: 'bankTransfer',
		state: 'received',
		amountINR: 4_680,
		receivedOn: '2026-11-24',
		recordedAt: '2026-11-24T05:00:00.000Z',
		recordedBy: 'adm_1',
		receiptNumber: 'RC/26-27/000010',
	};

	it('posts money received before the invoice to the advance, and after it to the customer’s debt', async () => {
		const { service, posted } = setup();
		await service.paymentReceived(payment as never, order, ctx, 'adm_1');
		expect(posted()[0]).toMatchObject({
			date: '2026-11-24',
			idempotencyKey: 'receipt:pay_1',
			source: { type: 'orderPayment', id: 'pay_1', number: 'RC/26-27/000010' },
			lines: [
				{ ledger: { id: 'led_hdfc' }, debitPaise: 468_000, locationId: 'loc_shop' },
				{ ledger: { role: 'customer_advances' }, creditPaise: 468_000, locationId: 'loc_shop' },
			],
		});
		const invoiced = setup({
			invoices: [
				{ id: 'ti_0', status: 'cancelled' },
				{ id: 'ti_1', status: 'issued' },
			],
		});
		await invoiced.service.paymentReceived(
			{ ...payment, receivedOn: null, receiptNumber: null } as never,
			{ ...order, shipsFromLocationId: undefined },
			ctx,
			null,
		);
		expect(invoiced.posted()[0]).toMatchObject({
			date: '2026-11-24',
			source: { number: 'ST-2611-482190' },
			lines: [{ locationId: 'loc_wh' }, { ledger: { role: 'debtors_control' } }],
		});
	});

	it('after the invoice, fills first what the invoice took from an advance never received', async () => {
		const { service, posted } = setup({
			invoices: [{ id: 'ti_1', status: 'issued' }],
			vouchers: {
				'taxInvoice:ti_1': {
					lines: [{ ledgerId: 'led_adv', locationId: 'loc_shop', debitPaise: 300_000, creditPaise: 0 }],
				},
			},
		});
		await service.paymentReceived(payment as never, order, ctx, null);
		expect(posted()[0]?.lines.slice(1)).toMatchObject([
			{ ledger: { role: 'customer_advances' }, creditPaise: 300_000 },
			{ ledger: { role: 'debtors_control' }, creditPaise: 168_000 },
		]);
	});

	it('gives "Post them" the failure of a payment the customer made, to list it', async () => {
		const gateway = { ...payment, method: 'gateway', recordedBy: null };
		await expect(
			setup({ postFails: new Error('voucher_problem:period_locked') }).service.paymentReceived(
				gateway as never,
				order,
				ctx,
				null,
				{ keepCustomerPayment: false },
			),
		).rejects.toThrow('period_locked');
	});

	it('posts a payment taken by a Payment methods row to its bank or clearing, else as before (revision 9)', async () => {
		const routed = setup({ landingFor: (m, i) => (m === 'pm_card' ? { id: `led_clearing_${String(i)}` } : null) });
		await routed.service.paymentReceived(
			{ ...payment, method: 'card', methodId: 'pm_card', instrumentId: 'pm_plutus2' } as never,
			order,
			ctx,
			null,
		);
		expect(routed.posted()[0]?.lines[0]).toMatchObject({ ledger: { id: 'led_clearing_pm_plutus2' } });
		const fallback = setup({ landingFor: () => null });
		await fallback.service.paymentReceived({ ...payment, methodId: 'pm_bank' } as never, order, ctx, null);
		expect(fallback.posted()[0]?.lines[0]).toMatchObject({ ledger: { id: 'led_hdfc' } });
	});

	it('posts a counter payment to the ledger it landed in, whatever its method (accounts brief P2)', async () => {
		const { service, posted } = setup();
		await service.paymentReceived({ ...payment, method: 'cash', ledgerId: 'led_till' } as never, order, ctx, null);
		expect(posted()[0]?.lines[0]).toMatchObject({ ledger: { id: 'led_till' } });
	});

	it('posts nothing for a payment not received or one that moves no money', async () => {
		const { service, ledger } = setup();
		expect(await service.paymentReceived({ ...payment, state: 'pending' } as never, order, ctx, null)).toBeNull();
		expect(
			await service.paymentReceived({ ...payment, method: 'onAccount' } as never, order, ctx, null),
		).toBeNull();
		expect(ledger.post).not.toHaveBeenCalled();
	});

	it('refuses a staff step in words, but keeps a gateway payment the customer already made (AP-D2)', async () => {
		const staff = setup({ landing: landingNone });
		await expect(staff.service.paymentReceived(payment as never, order, ctx, null)).rejects.toMatchObject({
			response: { issues: [expect.objectContaining({ message: 'money_lands_not_set:received_by_bank' })] },
		});
		const shop = setup({ postFails: new Error('voucher_problem:month_locked') });
		const gateway = { ...payment, method: 'gateway', recordedBy: null };
		expect(await shop.service.paymentReceived(gateway as never, order, ctx, null)).toBeNull();
		const link = setup({ postFails: new Error('voucher_problem:month_locked') });
		expect(
			await link.service.paymentReceived({ ...gateway, recordedBy: 'adm_1' } as never, order, ctx, null),
		).toBeNull();
	});

	it('reverses a received payment that is undone, and nothing for one never posted', async () => {
		const { service, ledger } = setup({
			vouchers: {
				'receipt:pay_1': {
					lines: [{ ledgerId: 'led_hdfc', locationId: 'loc_shop', debitPaise: 468_000, creditPaise: 0 }],
				},
			},
		});
		await service.paymentUndone(payment as never, '2026-11-25', ctx, null);
		expect(ledger.reverseByKey).toHaveBeenCalledWith(
			'receipt:pay_1',
			expect.objectContaining({ date: '2026-11-25', idempotencyKey: 'receipt:pay_1:void' }),
			ctx,
			null,
		);
		expect(
			await setup().service.paymentUndone({ ...payment, receivedOn: null } as never, '2026-11-25', ctx, null),
		).toBeNull();
	});

	it('posts a business receipt against what the business owes, from cash, UPI or the bank', async () => {
		const { service, posted } = setup({ landing: { ...landingNone, receivedByBank: 'led_hdfc' } });
		const receipt = { id: 'rcpt_1', number: 'RC/26-27/000011', businessName: 'Ganguly Stores' };
		for (const method of ['cash', 'upi', 'bankTransfer', 'cheque'] as const)
			await service.businessReceipt(receipt, { method, amountINR: 100, receivedOn: '2026-11-24' }, ctx, null);
		expect(posted().map((request) => request.lines[0])).toMatchObject([
			{ ledger: { role: 'cash' } },
			{ ledger: { role: 'upi_card_clearing' } },
			{ ledger: { id: 'led_hdfc' } },
			{ ledger: { id: 'led_hdfc' } },
		]);
		expect(posted()[0]).toMatchObject({
			idempotencyKey: 'businessReceipt:rcpt_1',
			lines: [{}, { ledger: { role: 'debtors_control' }, creditPaise: 10_000 }],
		});
	});

	it('posts a business receipt taken by a Payment methods row to its bank or clearing, else as before (revision 9)', async () => {
		const receipt = { id: 'rcpt_2', number: 'RC/26-27/000012', businessName: 'Ganguly Stores' };
		const routed = setup({ landingFor: (m) => (m === 'pm_card' ? { id: 'led_pine' } : null) });
		await routed.service.businessReceipt(
			receipt,
			{
				method: 'card',
				amountINR: 100,
				receivedOn: '2026-11-30',
				methodId: 'pm_card',
				instrumentId: 'pm_plutus2',
			},
			ctx,
			null,
		);
		await routed.service.businessReceipt(
			receipt,
			{ method: 'upi', amountINR: 100, receivedOn: '2026-11-30', methodId: 'pm_upi' },
			ctx,
			null,
		);
		await routed.service.businessReceipt(
			receipt,
			{ method: 'cash', amountINR: 100, receivedOn: '2026-11-30' },
			ctx,
			null,
		);
		expect(routed.posted().map((request) => request.lines[0])).toMatchObject([
			{ ledger: { id: 'led_pine' } },
			// No row clearing for this UPI: Where money lands' UPI ledger, as before.
			{ ledger: { id: 'led_hdfc' } },
			{ ledger: { role: 'cash' } },
		]);
	});

	it('posts TDS a customer deducted to TDS receivable, the business credited that much more (revision 10, H7)', async () => {
		const { service, posted, ledger } = setup({ landing: { ...landingNone, receivedByBank: 'led_hdfc' } });
		const receipt = { id: 'rcpt_3', number: 'RC/26-27/000013', businessName: 'Bharat Weaves' };
		await service.businessReceipt(
			receipt,
			{
				method: 'bankTransfer',
				amountINR: 49_950,
				receivedOn: '2026-11-30',
				tdsDeducted: { amountINR: 50, section: '194Q' },
			},
			ctx,
			'adm_1',
		);
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'tds_receivable',
			'TDS receivable',
			'loans_and_advances',
			'adm_1',
		);
		expect(
			(posted()[0]?.lines as { ledger: unknown; debitPaise?: number; creditPaise?: number }[]).map((l) => [
				l.ledger,
				l.debitPaise ?? 0,
				l.creditPaise ?? 0,
			]),
		).toEqual([
			[{ id: 'led_hdfc' }, 4_995_000, 0],
			[{ role: 'debtors_control' }, 0, 4_995_000],
			[{ id: 'led_role_tds_receivable' }, 5_000, 0],
			[{ role: 'debtors_control' }, 0, 5_000],
		]);
	});

	it('books what a bounced cheque leaves on the customer: the TDS that stands, and the bank’s charge passed on', async () => {
		const { service, posted } = setup();
		const receipt = { id: 'rcpt_4', number: 'RC/26-27/000014' };
		// Beside the receipt's own entry, at its place, on the day settled for the return.
		const onReturn = {
			date: '2026-12-02',
			late: 'never' as const,
			mayPostWhenClosed: true,
			locationId: 'loc_shop',
		};
		await service.bouncedTds(receipt, 100, onReturn, ctx, 'adm_1');
		// Without one, where the receipt would have been posted.
		const charge = { amountINR: 354.5, ledgerId: 'led_charges', returnedOn: '2026-11-30' };
		await service.bounceCharge(receipt, charge, { date: '2026-12-01' }, ctx, null);
		const source = { type: 'businessReceipt', ...receipt };
		expect(posted()).toEqual([
			{
				kind: 'journal',
				date: '2026-12-02',
				late: 'never',
				mayPostWhenClosed: true,
				narration: 'TDS deducted on receipt RC/26-27/000014, kept after the cheque bounced',
				source,
				idempotencyKey: 'businessReceipt:rcpt_4:bounced:tds',
				lines: [
					{ ledger: { id: 'led_role_tds_receivable' }, debitPaise: 10_000, locationId: 'loc_shop' },
					{ ledger: { role: 'debtors_control' }, creditPaise: 10_000, locationId: 'loc_shop' },
				],
			},
			{
				kind: 'journal',
				date: '2026-12-01',
				narration: "Bank's charge for the cheque returned on 2026-11-30, receipt RC/26-27/000014, to recover",
				source,
				idempotencyKey: 'businessReceipt:rcpt_4:bounced:charge',
				lines: [
					{ ledger: { role: 'debtors_control' }, debitPaise: 35_450, locationId: 'loc_wh' },
					{ ledger: { id: 'led_charges' }, creditPaise: 35_450, locationId: 'loc_wh' },
				],
			},
		]);
	});

	it('takes a returned cheque of the opening balances out of the bank it had landed in, and owes it again', async () => {
		const receipt = { id: 'rcpt_5', number: 'RC/26-27/000015' };
		const money = { amountINR: 10_000, returnedOn: '2026-04-05' };
		const at = { date: '2026-04-05', late: 'never' as const };
		const { service, posted } = setup({
			landingFor: (m, i) => (m === 'pm_bank' && i === 'b2' ? { id: 'led_sbi' } : null),
		});
		const back = (way: unknown) =>
			service.bouncedOpening(receipt, { ...money, way: way as never }, at, ctx, 'adm_1');
		await back({ method: 'cheque', methodId: 'pm_bank', instrumentId: 'b2' });
		await back({ method: 'cheque' });
		expect(posted()[0]).toEqual({
			kind: 'journal',
			date: '2026-04-05',
			late: 'never',
			narration: 'Cheque returned on 2026-04-05, receipt RC/26-27/000015: it was in the opening balances',
			source: { type: 'businessReceipt', ...receipt },
			idempotencyKey: 'businessReceipt:rcpt_5:bounced',
			lines: [
				{ ledger: { role: 'debtors_control' }, debitPaise: 1_000_000, locationId: 'loc_wh' },
				{ ledger: { id: 'led_sbi' }, creditPaise: 1_000_000, locationId: 'loc_wh' },
			],
		});
		// Marked against no Payment methods row: Where money lands' bank.
		expect(posted()[1]?.lines[1]).toMatchObject({ ledger: { id: 'led_hdfc' } });
	});

	it('refuses it when its bank is not known: none set, or a receipt that doesn’t say how it came', async () => {
		const receipt = { id: 'rcpt_6', number: 'RC/26-27/000016' };
		const { service, posted } = setup({ landing: landingNone });
		const back = (way: unknown) =>
			service.bouncedOpening(
				receipt,
				{ amountINR: 100, returnedOn: '2026-04-05', way: way as never },
				{ date: '2026-04-05' },
				ctx,
				null,
			);
		await expect(back({ method: 'cheque' })).rejects.toThrow('money_lands_not_set:received_by_bank');
		await expect(back(null)).rejects.toThrow('receipt_method_unknown');
		expect(posted()).toEqual([]);
	});

	it('takes an entry of a day once the books are set up, unless the day is from before they start', async () => {
		const { service } = setup({ booksStartOn: '2026-04-01' });
		expect(await service.takesDay('2026-04-01')).toBe(true);
		expect(await service.takesDay('2026-03-31')).toBe(false);
		expect(await setup({ notSetUp: true }).service.takesDay('2026-04-01')).toBe(false);
	});

	it('works out the advance an order still holds from its receipts, invoices and refunds', async () => {
		const line = (ledgerId: string, debitPaise: number, creditPaise: number) => ({
			ledgerId,
			locationId: 'loc_shop',
			debitPaise,
			creditPaise,
		});
		const { service } = setup({
			invoices: [{ id: 'ti_1', status: 'issued' }],
			vouchers: {
				'receipt:pay_1': { lines: [line('led_hdfc', 300_000, 0), line('led_adv', 0, 300_000)] },
				'receipt:pay_2': { lines: [line('led_adv', 0, 200_000)] },
				'receipt:pay_2:void': { lines: [line('led_adv', 50_000, 0)] },
				'taxInvoice:ti_1': { lines: [line('led_adv', 100_000, 0)] },
				'refundVoucher:rf_1': { lines: [line('led_adv', 25_000, 0)] },
			},
		});
		expect(await service.advanceHeldINR('ord_1')).toBe(3_250);
		const spent = setup({
			vouchers: { 'taxInvoice:ti_1': { lines: [line('led_adv', 100, 0)] } },
			invoices: [{ id: 'ti_1', status: 'issued' }],
		});
		expect(await spent.service.advanceHeldINR('ord_1')).toBe(0);
		expect(await setup({ advancesLedgers: [] }).service.advanceHeldINR('ord_1')).toBe(0);
	});

	it('gets the payment disputes store from the global persistence module, optional and last (Nest wiring)', () => {
		const self = Reflect.getMetadata('self:paramtypes', BooksPostingService) as { index: number; param: unknown }[];
		expect(self).toContainEqual({ index: 8, param: PAYMENT_DISPUTE_REPOSITORY });
		expect(Reflect.getMetadata('optional:paramtypes', BooksPostingService)).toContain(8);
		expect(Reflect.getMetadata('exports', PersistenceModule)).toContain(PAYMENT_DISPUTE_REPOSITORY);
		expect(Reflect.getMetadata('__module:global__', PersistenceModule)).toBe(true);
	});

	it('counts a refund made in PayPal for a cancelled order and a lost dispute settled from the advance (30 Nov)', async () => {
		const line = (ledgerId: string, debitPaise: number, creditPaise: number) => ({
			ledgerId,
			locationId: 'loc_shop',
			debitPaise,
			creditPaise,
		});
		const vouchers = {
			'receipt:pay_1': { lines: [line('led_hdfc', 300_000, 0), line('led_adv', 0, 300_000)] },
			'paypalRefund:cancellation:ord_1': { lines: [line('led_adv', 40_000, 0)] },
			'paymentDispute:pd_1:lost': { lines: [line('led_adv', 60_000, 0)] },
		};
		expect(await setup({ vouchers, disputes: [{ id: 'pd_1' }] }).service.advanceHeldINR('ord_1')).toBe(2_000);
		// With no dispute repository (as before), the PayPal refund still counts: its key comes from the order.
		expect(await setup({ vouchers }).service.advanceHeldINR('ord_1')).toBe(2_600);
		// A tax invoice after them uses only what is left, so nothing is held twice.
		const after = setup({
			invoices: [{ id: 'ti_1', status: 'issued' }],
			disputes: [{ id: 'pd_1' }],
			vouchers: { ...vouchers, 'taxInvoice:ti_1': { lines: [line('led_adv', 200_000, 0)] } },
		});
		expect(await after.service.advanceHeldINR('ord_1')).toBe(0);
	});

	it('counts an extra charge’s debit note as an invoice, from the debit note store, optional and last (30 Nov)', async () => {
		const line = (ledgerId: string, debitPaise: number, creditPaise: number) => ({
			ledgerId,
			locationId: 'loc_shop',
			debitPaise,
			creditPaise,
		});
		const vouchers = {
			'receipt:pay_1': { lines: [line('led_hdfc', 15_000, 0), line('led_adv', 0, 15_000)] },
			'debitNote:dn_1': { lines: [line('led_adv', 15_000, 0)] },
		};
		expect(await setup({ vouchers, debitNotes: [{ id: 'dn_1' }] }).service.advanceHeldINR('ord_1')).toBe(0);
		expect(await setup({ vouchers }).service.advanceHeldINR('ord_1')).toBe(150);
		const self = Reflect.getMetadata('self:paramtypes', BooksPostingService) as { index: number; param: unknown }[];
		expect(self).toContainEqual({ index: 9, param: DEBIT_NOTE_REPOSITORY });
		expect(Reflect.getMetadata('optional:paramtypes', BooksPostingService)).toContain(9);
		expect(Reflect.getMetadata('exports', PersistenceModule)).toContain(DEBIT_NOTE_REPOSITORY);
	});
});

describe('stock adjustments in the books (D5)', () => {
	const adjustment = {
		id: 'sa_1',
		number: 'SA/26-27/0004',
		action: 'remove' as const,
		outcome: 'writtenOff' as const,
		reasonCode: 'damage' as const,
		valueINR: 620,
		inputTaxINR: 31,
		at: '2026-11-22T06:00:00.000Z',
	};

	it('posts a write-off and its input tax reversal in one journal voucher (E1: ₹620 at 5%)', async () => {
		const { service, posted } = setup();
		expect(await service.stockAdjusted(adjustment, ctx, 'adm_owner')).toEqual({
			journalNumber: 'JV/26-27/000013',
			itcINR: 31,
		});
		expect(posted()[0]).toMatchObject({
			date: '2026-11-22',
			idempotencyKey: 'stockAdjustment:sa_1',
			narration: 'Stock adjustment SA/26-27/0004; input tax reversed, s.17(5)(h)',
			source: { type: 'stockAdjustment', id: 'sa_1', number: 'SA/26-27/0004' },
			lines: [
				{ ledger: { role: 'stock_loss' }, debitPaise: 62_000, locationId: 'loc_wh' },
				{ ledger: { role: 'stock_in_hand' }, creditPaise: 62_000, locationId: 'loc_wh' },
				{ ledger: { role: 'stock_loss' }, debitPaise: 3_100, locationId: 'loc_wh' },
				{ ledger: { role: 'input_cgst' }, creditPaise: 1_550, locationId: 'loc_wh' },
				{ ledger: { role: 'input_sgst' }, creditPaise: 1_550, locationId: 'loc_wh' },
			],
		});
	});

	it('posts an addition back into stock without tax, and nothing for no value or before the books are set up', async () => {
		const { service, posted } = setup();
		const added = await service.stockAdjusted(
			{ ...adjustment, action: 'add', outcome: null, reasonCode: 'manual_recount_correction', valueINR: 310 },
			ctx,
			null,
		);
		expect(added).toEqual({ journalNumber: 'JV/26-27/000013', itcINR: null });
		expect(posted()[0]).toMatchObject({ narration: 'Stock adjustment SA/26-27/0004' });
		expect(
			await service.stockAdjusted({ ...adjustment, reasonCode: 'supplier_shortage', valueINR: 0 }, ctx, null),
		).toEqual({ journalNumber: null, itcINR: null });
		const early = setup({ notSetUp: true });
		expect(await early.service.stockAdjusted(adjustment, ctx, null)).toEqual({ journalNumber: null, itcINR: null });
		expect(await early.service.willPost()).toBe(false);
		expect(await service.willPost()).toBe(true);
		expect(early.ledger.post).not.toHaveBeenCalled();
	});

	it('reverses a posted adjustment once, and nothing when it never posted', async () => {
		const original = {
			lines: [{ ledgerId: 'led_loss', locationId: 'loc_wh', debitPaise: 62_000, creditPaise: 0 }],
		};
		const { service, ledger } = setup({ vouchers: { 'stockAdjustment:sa_1': original as never } });
		const reversal = {
			id: 'sa_1',
			number: 'SA/26-27/0004',
			reversalId: 'sa_2',
			reversalNumber: 'SA/26-27/0005',
			at: adjustment.at,
		};
		expect(await service.stockAdjustmentReversed(reversal, ctx, 'adm_owner')).toBe('JV/26-27/000013');
		expect(ledger.reverseByKey).toHaveBeenCalledWith(
			'stockAdjustment:sa_1',
			expect.objectContaining({
				idempotencyKey: 'stockAdjustment:sa_1:reversed',
				reason: 'Stock adjustment SA/26-27/0004 reversed by SA/26-27/0005',
			}),
			ctx,
			'adm_owner',
		);
		expect(await setup().service.stockAdjustmentReversed(reversal, ctx, null)).toBeNull();
	});
});

describe('a stock count’s gain, once the bill of those goods is entered', () => {
	const count = { id: 'sc_5', number: 'SC/26-27/000005', on: '2026-11-20', yearEnd: false, locationId: null };
	type Items = Parameters<BooksPostingService['countGainTurnedBack']>[2];
	const turnedBack = async (made: ReturnType<typeof setup>, items: Items) => {
		const bill = { id: 'pe_9', number: 'PE/26-27/000009' };
		await made.service.countGainTurnedBack(bill, count, items, '2026-11-26', ctx, 'adm_owner', false);
		return made.posted();
	};
	const key = 'purchaseEntry:pe_9:count:sc_5';

	it('is turned back for what the count booked and nobody reversed', async () => {
		const made = setup({
			vouchers: {
				'stockAdjustment:sc_5:v1': { lines: [] },
				'stockAdjustment:sc_5:v2': { lines: [], reversedById: 'jv_7' },
			},
		});
		const posted = await turnedBack(made, [
			{ variantId: 'v1', gainINR: 900, costINR: 0 },
			{ variantId: 'v2', gainINR: 500, costINR: 40 },
			// Its entry never reached the books.
			{ variantId: 'v3', gainINR: 300, costINR: 40 },
		]);
		expect(posted).toMatchObject([
			{
				date: '2026-11-20',
				idempotencyKey: key,
				late: 'automatic',
				lines: [
					{ ledger: { role: 'stock_loss' }, debitPaise: 90_000 },
					{ ledger: { role: 'stock_in_hand' }, creditPaise: 90_000 },
				],
			},
		]);
	});

	it('leaves only the sold pieces’ cost for goods found at no known cost', async () => {
		expect(await turnedBack(setup(), [{ variantId: 'v4', gainINR: 0, costINR: 120 }])).toMatchObject([
			{
				date: '2026-11-26',
				idempotencyKey: `${key}:cost`,
				lines: [
					{ ledger: { role: 'cost_of_goods_sold' }, debitPaise: 12_000 },
					{ ledger: { role: 'stock_in_hand' }, creditPaise: 12_000 },
				],
			},
		]);
	});

	it('writes nothing before the books are set up, turned back or standing again', async () => {
		const early = setup({ notSetUp: true });
		expect(await turnedBack(early, [{ variantId: 'v1', gainINR: 0, costINR: 120 }])).toEqual([]);
		const bill = { id: 'pe_9', number: 'PE/26-27/000009', voidedOn: '2026-11-27' };
		await early.service.countGainRestored(bill, count.id, ctx, null);
		expect(early.ledger.reverseByKey).not.toHaveBeenCalled();
	});
});

describe('a gateway payment waits in its gateway’s own clearing (brief 26 revision 8)', () => {
	const order = { id: 'ord_1', orderNumber: 'ST-1', shipsFromLocationId: 'loc_shop' } as never;
	const paid = {
		id: 'pay_9',
		method: 'gateway',
		state: 'received',
		amountINR: 1_000,
		gateway: { id: 'paypal', attemptId: 'att_9', reference: 'PP_9', requestId: null },
		receivedOn: '2026-12-02',
		recordedAt: '2026-12-02T05:00:00.000Z',
		recordedBy: null,
		receiptNumber: null,
	};
	const banked = {
		paysInto: { ccavenue: [], razorpay: [], paypal: [{ bankAccountId: 'bank_1', from: '2026-11-30' }] },
	};

	it('lands in the gateway’s own clearing, made the first time, once the gateway has a bank', async () => {
		const { service, ledger, posted } = setup({ routing: banked });
		await service.paymentReceived(paid as never, order, ctx, 'adm_1');
		// Revision 9 (F7): in Money on its way to the bank once the books have it.
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'gateway_clearing_paypal',
			'PayPal clearing',
			'money_on_its_way',
			'adm_1',
		);
		expect(posted()[0]?.lines[0]).toMatchObject({
			ledger: { id: 'led_role_gateway_clearing_paypal' },
			debitPaise: 100_000,
		});
		const before = setup({ routing: banked, groupMissing: true });
		await before.service.paymentReceived(paid as never, order, ctx, 'adm_1');
		expect(before.ledger.ensureRoleLedger).toHaveBeenLastCalledWith(
			'gateway_clearing_paypal',
			'PayPal clearing',
			'current_assets',
			'adm_1',
		);
	});

	it('takes a gateway’s refund from where its payments wait: its own clearing, else Where money lands (A-10)', async () => {
		const own = setup({ routing: banked });
		expect(await own.service.gatewayMoney('paypal', 'adm_1')).toEqual({ id: 'led_role_gateway_clearing_paypal' });
		const none = setup({ routing: null });
		expect(await none.service.gatewayMoney('ccavenue', 'adm_1')).toEqual({ role: 'gateway_clearing' });
		// A payment that names no gateway: where gateway money lands.
		expect(await own.service.gatewayMoney(undefined, 'adm_1')).toEqual({ role: 'gateway_clearing' });
	});

	it('lands where Where money lands puts gateway money while the gateway has no bank, or none is stored', async () => {
		for (const over of [
			{ routing: null },
			{ routing: { paysInto: { ccavenue: [], razorpay: [], paypal: [] } } },
			{ noSite: true },
		]) {
			const { service, ledger, posted } = setup(over);
			await service.paymentReceived(paid as never, order, ctx, null);
			expect(ledger.ensureRoleLedger).not.toHaveBeenCalled();
			expect(posted()[0]?.lines[0]).toMatchObject({ ledger: { role: 'gateway_clearing' } });
		}
	});
});

describe('goods kept out at the goods check that the supplier will not take back', () => {
	/** Two damaged sarees of ₹2,400 the pair, ₹120 of GST on them. */
	const kept = (over: Record<string, unknown> = {}) =>
		({
			id: 'pr_1',
			supplierName: 'Bose Textiles',
			purchaseEntryNumber: 'PE/26-27/000004',
			locationId: 'loc_shop',
			reason: 'damaged_on_arrival',
			taxableINR: 2_400,
			cgstINR: 60,
			sgstINR: 60,
			igstINR: 0,
			totalINR: 2_520,
			writeOff: { id: 'wo_1', on: '2026-12-10' },
			...over,
		}) as never;

	it('are written off with their input tax, each in an entry of its own, at the return’s place', async () => {
		const { service, posted } = setup();
		const numbers = await service.keptOutWrittenOff(kept(), true, ctx, 'adm_1', true);
		expect(numbers).toEqual(['JV/26-27/000013', 'JV/26-27/000013']);
		expect(
			posted().map((p: Record<string, unknown>) => [
				p['date'],
				p['source'],
				p['mayPostWhenClosed'],
				p['narration'],
			]),
		).toEqual([
			[
				'2026-12-10',
				{ type: 'purchaseReturn', id: 'pr_1', number: null },
				true,
				'Not taken back by the supplier, written off: PE/26-27/000004 · Bose Textiles',
			],
			[
				'2026-12-10',
				{ type: 'purchaseItcReversal', id: 'pr_1', number: null },
				true,
				'Input tax reversed on goods the supplier did not take back: PE/26-27/000004 · Bose Textiles, s.17(5)(h)',
			],
		]);
		expect(posted()[1]?.lines).toEqual([
			{ ledger: { role: 'stock_loss' }, debitPaise: 120_00, locationId: 'loc_shop' },
			{ ledger: { role: 'input_cgst' }, creditPaise: 60_00, locationId: 'loc_shop' },
			{ ledger: { role: 'input_sgst' }, creditPaise: 60_00, locationId: 'loc_shop' },
		]);
	});

	it('leave the tax alone when none was claimed, and say "the bill" for an entry with no number', async () => {
		const { service, posted } = setup();
		const numbers = await service.keptOutWrittenOff(kept({ purchaseEntryNumber: null }), false, ctx, null);
		expect(numbers).toHaveLength(1);
		expect(posted().map((p: Record<string, unknown>) => p['narration'])).toEqual([
			'Not taken back by the supplier, written off: the bill · Bose Textiles',
		]);
		const before = setup({ notSetUp: true });
		expect(await before.service.keptOutWrittenOff(kept(), true, ctx, null)).toEqual([]);
		expect(before.ledger.post).not.toHaveBeenCalled();
	});
});

describe('a payment whose month is shut', () => {
	it('is posted on the open day the person accepted, and never on one nobody chose', async () => {
		const { service, posted } = setup();
		const payment = {
			id: 'pay_9',
			mode: 'bank_transfer',
			amountINR: 1_050,
			tdsINR: 0,
			paidOn: '2026-10-14',
		} as never;
		const stamp = { date: '2026-10-14', keyedLate: 42, kind: 'money' as const };
		await service.supplierPaid(payment, entry, ctx, 'adm_1', {
			bookOn: '2026-12-01',
			mayPostWhenClosed: true,
			stamp,
		});
		await service.supplierPaid(payment, entry, ctx, 'adm_1');
		expect(posted().map((p: Record<string, unknown>) => [p['date'], p['late'], p['mayPostWhenClosed']])).toEqual([
			['2026-10-14', { bookOn: '2026-12-01' }, true],
			['2026-10-14', undefined, undefined],
		]);
		// How late it was keyed, and with whom, go with the entry; a payment no person typed says neither.
		expect(posted().map((p: Record<string, unknown>) => [p['stamp'], p['about']])).toEqual([
			[stamp, { party: 'Bose Textiles' }],
			[undefined, undefined],
		]);
	});
});
