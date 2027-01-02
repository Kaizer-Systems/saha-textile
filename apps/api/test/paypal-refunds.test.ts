import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PaypalRefund, PaypalRefundWrite } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import { PaypalRefundsController } from '../src/returns/paypal-refunds.controller';
import { PaypalRefundsService } from '../src/returns/paypal-refunds.service';
import { ReturnsModule } from '../src/returns/returns.module';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('ret_problem_', 'rf_problem_');

/** "Refunded in PayPal" (wallet brief W11, CA A2.5 (a)) with in-memory stores. */

const NOW = new Date('2026-11-29T10:00:00.000Z');
const paypal = (patch: Record<string, unknown> = {}) => ({
	id: 'pay_1',
	orderId: 'ord_1',
	method: 'gateway',
	state: 'received',
	amountINR: 9_400,
	currency: 'GBP',
	amount: 94.34,
	gateway: { id: 'paypal', attemptId: 'att_1', reference: '5TY12345', requestId: null },
	...patch,
});
const noteOf = (patch: Record<string, unknown> = {}) => ({
	id: 'cn_1',
	number: 'CN/26-27/000004',
	orderId: 'ord_1',
	status: 'issued',
	locationId: 'loc_bar',
	totalINR: 9_400,
	version: 3,
	refund: { status: 'due', method: null },
	...patch,
});
const voucherOf = (patch: Record<string, unknown> = {}) => ({
	id: 'rf_1',
	number: 'RF/26-27/000019',
	orderId: 'ord_1',
	paymentId: 'pay_1',
	how: 'wallet',
	status: 'refunded',
	amountINR: 8_836,
	amount: 8_836,
	chargeINR: 564,
	locationId: 'loc_bar',
	...patch,
});
const write = (patch: Partial<PaypalRefundWrite> = {}): PaypalRefundWrite => ({
	kind: 'refund',
	transactionId: '8AB12345CD678901E',
	date: '2026-11-29',
	amount: 94.34,
	rupeesDebitedINR: 9_812.5,
	feeINR: 0,
	feeGstINR: 0,
	gstInvoice: false,
	takenFrom: 'paypal_balance',
	bankLedgerId: null,
	reason: 'Settled by phone',
	against: { type: 'creditNote', id: 'cn_1' },
	...patch,
});

interface Options {
	noOrder?: boolean;
	status?: string;
	customerId?: string | null;
	payments?: ReturnType<typeof paypal>[];
	note?: ReturnType<typeof noteOf> | null;
	voucher?: ReturnType<typeof voucherOf> | null;
	vouchers?: ReturnType<typeof voucherOf>[];
	landing?: string | null;
	locations?: unknown[];
	insertError?: string;
	walletError?: string;
	/** Another refund took from the payment after it was read: its cap has less left than this record needs. */
	taken?: boolean;
	/** What the order money rule lets the note give back; its total when left out. */
	refundableINR?: number;
	/** PayPal's own clearing (brief 26 revision 8), once it has a bank. */
	clearing?: { id: string } | null;
}

function setup(options: Options = {}) {
	const records: PaypalRefund[] = [];
	const posted: { lines: { ledger: unknown; debitPaise?: number; creditPaise?: number }[]; source: unknown }[] = [];
	const notesSaved: unknown[][] = [];
	/** R1-17: the notes whose wallet money went out in PayPal, as they were told. */
	const paidThere: unknown[][] = [];
	/** What the record took of the payment's cap, and what it raised its refunded total by, in paise. */
	const claimed: unknown[][] = [];
	const settled: unknown[][] = [];
	const walletMoves: unknown[] = [];
	const logged: unknown[][] = [];
	const ensured: unknown[][] = [];
	const order = {
		id: 'ord_1',
		orderNumber: 'ST-2611-482190',
		status: options.status ?? 'delivered',
		buyer:
			options.customerId === null
				? { name: 'Emma' }
				: { name: 'Emma', customerId: options.customerId ?? 'cus_1' },
	};
	const service = new PaypalRefundsService(
		{
			insert: async (record: PaypalRefund) => {
				if (options.insertError) throw new Error(options.insertError);
				records.push(record);
				return record;
			},
			listForOrder: async (orderId: string) => records.filter((r) => r.orderId === orderId),
		},
		{ findById: async () => (options.noOrder ? null : order) } as never,
		{
			listByOrder: async () => options.payments ?? [paypal()],
			claimRefund: async (...args: unknown[]) => (claimed.push(args), !options.taken),
			settleRefund: async (...args: unknown[]) => void settled.push(args),
		} as never,
		{ get: async () => (options.note === undefined ? noteOf() : options.note) } as never,
		{
			get: async () => (options.voucher === undefined ? voucherOf() : options.voucher),
			listForOrder: async () => options.vouchers ?? [],
		} as never,
		{ get: async () => ({ receivedByGateway: options.landing ?? null }) } as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_wh', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		{ withTransaction: async (run: (context: unknown) => unknown) => run({ tx: 1 }) } as never,
		{
			post: async (request: (typeof posted)[number]) => (posted.push(request), { id: 'jv_7' }),
			ensureRoleLedger: async (...args: unknown[]) => (ensured.push(args), 'led_wallet'),
			chart: async () => ({
				groups: [
					{ id: 'grp_bank', parentId: null, systemKey: 'bank_accounts' },
					{ id: 'grp_exp', parentId: null, systemKey: 'indirect_expenses' },
				],
				ledgers: [
					{ id: 'led_hdfc', groupId: 'grp_bank', systemKey: null },
					{ id: 'led_rent', groupId: 'grp_exp', systemKey: null },
				],
			}),
		} as never,
		{
			move: async (...args: unknown[]) => {
				if (options.walletError) throw new Error(options.walletError);
				walletMoves.push(args[0]);
				return {};
			},
		} as never,
		{ append: async (...args: unknown[]) => void logged.push(args) } as never,
		{
			paidElsewhere: async (...args: unknown[]) => (notesSaved.push(args), args[0]),
			walletPaidInPaypal: async (...args: unknown[]) => (paidThere.push(args), args[0]),
			refundableINR: async (note: { totalINR: number }) => options.refundableINR ?? note.totalINR,
		} as never,
		{ gatewayClearing: async () => options.clearing ?? null },
	);
	return { service, records, posted, notesSaved, paidThere, claimed, settled, walletMoves, logged, ensured };
}

const code = async (promise: Promise<unknown>) =>
	promise.then(
		() => 'no refusal',
		(error: { message: string }) => error.message,
	);

describe('recording a refund made in PayPal', () => {
	it('settles a credit note still due: the customer’s debt, PayPal’s rupees, the loss, and the note marked paid', async () => {
		const { service, records, posted, notesSaved, walletMoves, logged } = setup();
		const record = await service.record('ord_1', write(), 'adm_1', NOW);
		expect(record).toMatchObject({
			paymentId: 'pay_1',
			currency: 'GBP',
			rate: 104.0121,
			owedINR: 9_400,
			differenceINR: 412.5,
			against: { type: 'creditNote', id: 'cn_1', number: 'CN/26-27/000004' },
			locationId: 'loc_bar',
			voucherId: 'jv_7',
			createdBy: 'adm_1',
		});
		expect(records).toEqual([record]);
		expect(
			posted[0]?.lines.map(({ ledger, debitPaise, creditPaise }) => [ledger, debitPaise, creditPaise]),
		).toEqual([
			[{ role: 'debtors_control' }, 940_000, undefined],
			[{ role: 'gateway_clearing' }, undefined, 981_250],
			[{ role: 'exchange_difference' }, 41_250, undefined],
		]);
		expect(posted[0]?.source).toEqual({ type: 'paypalRefund', id: record.id, number: '8AB12345CD678901E' });
		// Through the returns service's own step, so the business account and the return follow (review B9).
		expect(notesSaved[0]?.[0]).toMatchObject({ id: 'cn_1' });
		expect(notesSaved[0]?.[1]).toMatchObject({
			status: 'paid',
			method: 'paypal',
			// PayPal's own day in India, not the moment it was recorded.
			paidAt: new Date(`${record.date}T00:00:00+05:30`).toISOString(),
			reference: '8AB12345CD678901E',
			amount: 94.34,
			voucherId: 'jv_7',
		});
		expect(notesSaved[0]?.[2]).toEqual({ way: 'paypal', amountINR: 9_400 });
		expect(notesSaved[0]?.[5]).toEqual({ tx: 1 });
		expect(walletMoves).toEqual([]);
		expect(logged[0]?.slice(0, 4)).toEqual(['adm_1', 'paypalRefund.record', 'order', 'ord_1']);
		// The line is written in the refund's own transaction, once.
		expect(logged.map((row) => row[6])).toEqual([{ tx: 1 }]);
		expect(await service.listForOrder('ord_1')).toEqual([record]);
	});

	it('takes back from the wallet a credit note already paid there, out of the bank PayPal debited, with fee and GST', async () => {
		const { service, posted, notesSaved, paidThere, walletMoves, ensured } = setup({
			note: noteOf({ refund: { status: 'paid', method: 'wallet' } }),
		});
		const record = await service.record(
			'ord_1',
			write({
				takenFrom: 'bank',
				bankLedgerId: 'led_hdfc',
				rupeesDebitedINR: 9_100,
				feeINR: 150,
				feeGstINR: 27,
				gstInvoice: true,
				kind: 'dispute',
			}),
			null,
			NOW,
		);
		expect(record.differenceINR).toBe(-300);
		expect(ensured[0]?.[0]).toBe('customer_wallet');
		expect(posted[0]?.lines.map((l) => l.ledger)).toEqual([
			{ id: 'led_wallet' },
			{ id: 'led_hdfc' },
			{ role: 'exchange_difference' },
			{ role: 'gateway_charges' },
			{ role: 'input_igst' },
			{ id: 'led_hdfc' },
		]);
		expect(walletMoves[0]).toMatchObject({
			customerId: 'cus_1',
			kind: 'paid_in_paypal',
			amountINR: 9_400,
			document: { type: 'paypalRefund', number: '8AB12345CD678901E' },
		});
		expect(notesSaved).toEqual([]);
		// R1-17: the note says its money went out in PayPal, in the same step, so the wallet doesn't give it back again.
		expect(paidThere).toEqual([
			[
				expect.objectContaining({ id: 'cn_1' }),
				{
					recordId: record.id,
					transactionId: '8AB12345CD678901E',
					voucherId: 'jv_7',
					amountINR: 9_400,
					on: record.date,
				},
				{ tx: 1 },
			],
		]);
	});

	it('refuses a note whose wallet money already went out in PayPal', async () => {
		const paidInPaypal = {
			recordId: 'ppr_1',
			transactionId: '8AB12345CD678901E',
			voucherId: 'jv_6',
			amountINR: 9_400,
			on: '2026-12-22',
		};
		const made = setup({ note: noteOf({ refund: { status: 'paid', method: 'wallet', paidInPaypal } }) });
		expect(await code(made.service.record('ord_1', write({ transactionId: '9ZZ12345CD678901E' }), null))).toBe(
			'paypal_refund_recorded',
		);
		expect([made.posted, made.walletMoves, made.paidThere]).toEqual([[], [], []]);
	});

	it('settles what the note could still give back, or what it really gave the wallet, never its total', async () => {
		// Part paid: ₹5,400 of the ₹9,400 note was money received above what the order is worth.
		const due = setup({ refundableINR: 5_400 });
		expect(await due.service.record('ord_1', write({ rupeesDebitedINR: 5_400 }), 'adm_1', NOW)).toMatchObject({
			owedINR: 5_400,
			differenceINR: 0,
		});
		expect(due.notesSaved[0]?.[2]).toEqual({ way: 'paypal', amountINR: 5_400 });
		// The wallet got ₹5,400 of it: that is what comes out of the wallet again.
		const walleted = (refund: object) =>
			setup({ note: noteOf({ refund: { status: 'paid', method: 'wallet', ...refund } }) });
		for (const refund of [{ gaveBack: [{ way: 'wallet', amountINR: 5_400 }], amount: 5_400 }, { amount: 5_400 }]) {
			const made = walleted(refund);
			const record = await made.service.record('ord_1', write({ rupeesDebitedINR: 5_400 }), 'adm_1', NOW);
			expect(record).toMatchObject({ owedINR: 5_400, differenceINR: 0 });
			expect(made.walletMoves[0]).toMatchObject({ kind: 'paid_in_paypal', amountINR: 5_400 });
		}
		// Nothing was received above what the order is worth: there is nothing PayPal could have given back for it.
		expect(await code(setup({ refundableINR: 0 }).service.record('ord_1', write(), null))).toBe(
			'credit_note_refund_nothing_received',
		);
	});

	it('takes back from the wallet a refund voucher that went there, into the gateway’s own landing ledger', async () => {
		const { service, posted, walletMoves } = setup({ landing: 'led_paypal' });
		const record = await service.record(
			'ord_1',
			write({ against: { type: 'refundVoucher', id: 'rf_1' }, rupeesDebitedINR: 8_836, kind: 'chargeback' }),
			'adm_1',
			NOW,
		);
		expect(record).toMatchObject({ owedINR: 8_836, differenceINR: 0, against: { number: 'RF/26-27/000019' } });
		expect(posted[0]?.lines.map((l) => l.ledger)).toEqual([{ id: 'led_wallet' }, { id: 'led_paypal' }]);
		expect(walletMoves[0]).toMatchObject({ amountINR: 8_836 });
	});

	it('takes the rupees out of PayPal’s own clearing once it has one (brief 26 revision 8)', async () => {
		const { service, posted } = setup({ landing: 'led_paypal', clearing: { id: 'led_clearing_paypal' } });
		await service.record('ord_1', write(), 'adm_1', NOW);
		expect(posted[0]?.lines[1]).toMatchObject({ ledger: { id: 'led_clearing_paypal' }, creditPaise: 981_250 });
	});

	it('settles a cancelled order’s PayPal payment still held: the advance, and the payment’s cap and refunded total', async () => {
		const { service, posted, claimed, settled } = setup({
			status: 'cancelled',
			vouchers: [voucherOf({ paymentId: 'pay_other', amountINR: 100 })],
		});
		const record = await service.record(
			'ord_1',
			write({ against: { type: 'cancellation', id: 'ord_1' } }),
			'adm_1',
		);
		expect(record).toMatchObject({ owedINR: 9_400, locationId: 'loc_wh', against: { number: 'ST-2611-482190' } });
		expect(posted[0]?.lines[0]).toMatchObject({ ledger: { role: 'customer_advances' }, debitPaise: 940_000 });
		// In the record's own transaction, from the stored figures: the payment as it was read is never saved back.
		expect(claimed).toEqual([['pay_1', 940_000, { tx: 1 }]]);
		expect(settled).toEqual([['pay_1', 940_000, { tx: 1 }]]);
	});

	it('gives back only what earlier vouchers left on the cancelled order’s payment', async () => {
		const { service, claimed, settled } = setup({
			status: 'cancelled',
			vouchers: [voucherOf({ amountINR: 2_000, chargeINR: 0 })],
		});
		const record = await service.record(
			'ord_1',
			write({ against: { type: 'cancellation', id: 'ord_1' }, rupeesDebitedINR: 7_400 }),
			'adm_1',
			NOW,
		);
		expect(record).toMatchObject({ owedINR: 7_400, differenceINR: 0 });
		expect([claimed, settled].map((rows) => rows.map((row) => row[1]))).toEqual([[740_000], [740_000]]);
	});

	it('refuses the cancelled order’s payment when another refund took from it after it was read', async () => {
		const { service, settled, logged } = setup({ status: 'cancelled', taken: true });
		expect(
			await code(
				service.record('ord_1', write({ against: { type: 'cancellation', id: 'ord_1' } }), 'adm_1', NOW),
			),
		).toBe('paypal_refund_not_open');
		expect([settled, logged]).toEqual([[], []]);
	});

	it('refuses an order that is missing or has no PayPal payment', async () => {
		await expect(setup({ noOrder: true }).service.record('ord_9', write(), null)).rejects.toThrow(
			NotFoundException,
		);
		for (const payments of [
			[paypal({ gateway: { id: 'ccavenue' } })],
			[paypal({ method: 'upi' })],
			[paypal({ state: 'failed' })],
			[paypal({ state: 'void' })],
		])
			expect(await code(setup({ payments }).service.record('ord_1', write(), null))).toBe(
				'paypal_refund_no_paypal_payment',
			);
	});

	it('refuses a credit note while its own refund is being sent, and records nothing', async () => {
		const sending = { at: '2026-12-24T05:00:00.000Z', by: null, write: { how: 'each' }, claims: [] };
		const { service, records, posted } = setup({ note: noteOf({ refund: { status: 'due', sending } }) });
		expect(
			await code(service.record('ord_1', write({ against: { type: 'creditNote', id: 'cn_1' } }), 'adm_1', NOW)),
		).toBe('credit_note_refund_being_sent');
		expect([records.length, posted.length]).toEqual([0, 0]);
	});

	it('refuses a document that is not open for it', async () => {
		const cases: [Options, PaypalRefundWrite['against']][] = [
			[{ note: null }, { type: 'creditNote', id: 'cn_1' }],
			[{ note: noteOf({ orderId: 'ord_2' }) }, { type: 'creditNote', id: 'cn_1' }],
			[{ note: noteOf({ status: 'draft' }) }, { type: 'creditNote', id: 'cn_1' }],
			[{ note: noteOf({ refund: { status: 'paid', method: 'gateway' } }) }, { type: 'creditNote', id: 'cn_1' }],
			[{ note: noteOf({ refund: null }) }, { type: 'creditNote', id: 'cn_1' }],
			[{ note: noteOf({ debitNoteId: 'dn_1' }) }, { type: 'creditNote', id: 'cn_1' }],
			[{ voucher: null }, { type: 'refundVoucher', id: 'rf_1' }],
			[{ voucher: voucherOf({ orderId: 'ord_2' }) }, { type: 'refundVoucher', id: 'rf_1' }],
			[{ voucher: voucherOf({ how: 'gateway' }) }, { type: 'refundVoucher', id: 'rf_1' }],
			[{ voucher: voucherOf({ status: 'failed' }) }, { type: 'refundVoucher', id: 'rf_1' }],
			[{ voucher: voucherOf({ paymentId: 'pay_wallet_share' }) }, { type: 'refundVoucher', id: 'rf_1' }],
			[{ status: 'cancelled' }, { type: 'cancellation', id: 'ord_2' }],
			[{}, { type: 'cancellation', id: 'ord_1' }],
			[
				{ status: 'cancelled', payments: [paypal({ state: 'refunded' })] },
				{ type: 'cancellation', id: 'ord_1' },
			],
			[
				{ status: 'cancelled', vouchers: [voucherOf({ amountINR: 9_400 })] },
				{ type: 'cancellation', id: 'ord_1' },
			],
		];
		for (const [options, against] of cases)
			expect(await code(setup(options).service.record('ord_1', write({ against }), null))).toBe(
				'paypal_refund_not_open',
			);
		expect(
			await code(
				setup({ status: 'cancelled', locations: [] }).service.record(
					'ord_1',
					write({ against: { type: 'cancellation', id: 'ord_1' } }),
					null,
				),
			),
		).toBe('books_need_a_location');
	});

	it('refuses wallet money with no customer, and a bank that is not a bank', async () => {
		const voucher = write({ against: { type: 'refundVoucher', id: 'rf_1' } });
		expect(await code(setup({ customerId: null }).service.record('ord_1', voucher, null))).toBe(
			'refund_wallet_needs_customer',
		);
		for (const bankLedgerId of ['led_rent', 'led_gone']) {
			const error = await setup()
				.service.record('ord_1', write({ takenFrom: 'bank', bankLedgerId }), null)
				.catch((e: unknown) => e);
			expect(error).toBeInstanceOf(BadRequestException);
			expect((error as Error).message).toBe('paypal_refund_needs_bank');
		}
	});

	it('refuses a second record and wallet money already spent, and passes other failures on', async () => {
		const voucher = write({ against: { type: 'refundVoucher', id: 'rf_1' } });
		const twice = await setup({ insertError: 'duplicate_paypal_refund' })
			.service.record('ord_1', write(), null)
			.catch((e: unknown) => e);
		expect(twice).toBeInstanceOf(ConflictException);
		expect((twice as Error).message).toBe('paypal_refund_recorded');
		expect(await code(setup({ insertError: 'disk' }).service.record('ord_1', write(), null))).toBe('disk');
		expect(await code(setup({ walletError: 'wallet_balance_short' }).service.record('ord_1', voucher, null))).toBe(
			'paypal_refund_wallet_spent',
		);
		expect(await code(setup({ walletError: 'disk' }).service.record('ord_1', voucher, null))).toBe('disk');
	});
});

describe('PayPal refund routes', () => {
	it('lists an order’s records and records one as the signed-in staff member', async () => {
		const calls: unknown[][] = [];
		const service = {
			listForOrder: async (...args: unknown[]) => (calls.push(args), []),
			record: async (...args: unknown[]) => (calls.push(args), 'recorded'),
		};
		const controller = new PaypalRefundsController(service as never);
		expect(await controller.list('ord_1')).toEqual([]);
		expect(await controller.record('ord_1', write(), { userId: 'adm_1' } as never)).toBe('recorded');
		expect(await controller.record('ord_1', write())).toBe('recorded');
		expect(calls.map((c) => c.at(-1))).toEqual(['ord_1', 'adm_1', null]);
	});

	it('is provided by the returns module, which imports the wallet', () => {
		expect(Reflect.getMetadata('providers', ReturnsModule)).toContain(PaypalRefundsService);
		expect(Reflect.getMetadata('controllers', ReturnsModule)).toContain(PaypalRefundsController);
	});
});
