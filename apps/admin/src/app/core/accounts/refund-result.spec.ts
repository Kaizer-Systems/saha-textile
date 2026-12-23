import { describe, expect, it } from 'vitest';

import { goneBack, happenedRows, refundAlert, refundToast, rowResults, stillOpen, wentThrough } from './refund-result';

import type { RefundTable, RefundTableRow } from './refund-table';

/** The words as "key{params}", so each test reads which words were picked and with what. */
const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}${JSON.stringify(params)}` : key);
const money = (value: number) => `₹${value}`;

const voucher = (patch: Record<string, unknown> = {}) =>
	({
		id: 'rf_17',
		number: 'RF/26-27/000017',
		paymentId: 'pay_gc',
		how: 'gift_card',
		status: 'refunded',
		refusal: null,
		amountINR: 1_750,
		markupINR: 0,
		receiptNumber: 'RC/26-27/000081',
		date: '2026-12-23',
		...patch,
	}) as never;
/** A new lot as the server names it: money (its card's date or the grace), or promotional balance (B10-PROMO). */
const lot = (patch: Record<string, unknown> = {}) => ({
	last4: 'AB12',
	backINR: 1_750,
	until: '2027-03-31',
	why: { rule: 'once', lotExpiresOn: '2027-03-31' },
	...patch,
});
const refused = voucher({
	id: 'rf_18',
	number: 'RF/26-27/000018',
	paymentId: 'pay_on',
	how: 'gateway',
	status: 'failed',
	refusal: 'Invalid reference number',
	amountINR: 3_250,
	receiptNumber: 'RC/26-27/000082',
});
const waiting = voucher({
	id: 'rf_19',
	number: 'RF/26-27/000019',
	paymentId: 'pay_on2',
	how: 'gateway',
	status: 'waiting_for_gateway',
	amountINR: 500,
	receiptNumber: null,
});

const row = (patch: Partial<RefundTableRow>): RefundTableRow => ({
	kind: 'rupee',
	paymentId: '',
	by: '',
	sub: '',
	paidINR: 0,
	backINR: 0,
	until: '',
	why: '',
	own: null,
	label: '',
	help: '',
	openHelp: '',
	notes: [],
	kept: null,
	promo: null,
	...patch,
});

describe("the order's promotional money in Cancel and refund's answer (B10-PROMO screens)", () => {
	it('reads Given back with its date, or Not given back when the promotion had ended, with no voucher to open', () => {
		const table: RefundTable = {
			rows: [
				row({ kind: 'card', backINR: 1_000, promo: { last4: 'PHMQ', until: '2027-03-31' } }),
				row({
					kind: 'card',
					backINR: 0,
					kept: { amountINR: 300, cards: 'OLDX' },
					promo: { last4: 'OLDX', until: '2026-12-01' },
				}),
				row({ kind: 'card', backINR: 1_750 }),
			],
			share: '',
		};
		const results = rowResults(table, [voucher(), refused], [], t, money);
		expect(results.slice(0, 2)).toEqual([
			{
				backINR: 1_000,
				items: [
					{
						id: '',
						number: '',
						through: true,
						pill: 'success',
						status: 'rf_res_pill_promo_back',
						line: 'rf_res_went_gift_card_promo{"amount":"₹1000","date":"31 Mar 2027"}',
						due: null,
					},
				],
			},
			{
				backINR: 0,
				items: [
					{
						id: '',
						number: '',
						through: true,
						pill: 'pending',
						status: 'rf_res_pill_kept',
						line: 'rf_res_gift_card_kept{"amount":"₹300","cards":"OLDX","date":"1 Dec 2026"}',
						due: null,
					},
				],
			},
		]);
		// The gift card payment's own row still reads its voucher.
		expect(results[2]?.items.map((item) => item.id)).toEqual(['rf_17']);
	});
});

describe('Cancel and refund’s answer (B7-RF3)', () => {
	it('counts refunded and set-off money as gone through, refused and unanswered as still open, refused first', () => {
		expect([refused, voucher(), voucher({ status: 'kept' }), waiting].map((v) => wentThrough(v))).toEqual([
			false,
			true,
			true,
			false,
		]);
		expect(stillOpen([waiting, voucher(), refused]).map((v: { id: string }) => v.id)).toEqual(['rf_18', 'rf_19']);
	});

	it('gives each row its result: a rupee row what its vouchers paid, the others their plan once all went through', () => {
		const table: RefundTable = {
			share: '',
			rows: [
				row({ kind: 'card', paidINR: 1_750, backINR: 1_750 }),
				row({ kind: 'rupee', paymentId: 'pay_on', paidINR: 3_250, backINR: 3_250 }),
				row({ kind: 'wallet', paidINR: 200, backINR: 200 }),
				row({ kind: 'paypal', paidINR: 900, backINR: 954 }),
				row({ kind: 'rupee', paymentId: 'pay_cash', paidINR: 100, backINR: 100 }),
			],
		};
		const payments = [
			{ id: 'pay_w', method: 'wallet', gateway: null },
			{ id: 'pay_pp', method: 'gateway', gateway: { id: 'paypal' } },
			{ id: 'pay_on', method: 'gateway', gateway: { id: 'ccavenue' } },
		] as never;
		const results = rowResults(
			table,
			[
				voucher(),
				refused,
				voucher({ id: 'rf_w', paymentId: 'pay_w', how: 'wallet', amountINR: 200 }),
				voucher({ id: 'rf_pp', paymentId: 'pay_pp', how: 'wallet', status: 'failed', amountINR: 900 }),
				voucher({ id: 'rf_x', paymentId: 'pay_gone', how: 'wallet' }),
			],
			payments,
			t,
			money,
		);
		expect(results.map((r) => r.backINR)).toEqual([1_750, 0, 200, 0, 0]);
		expect(results[0]?.items).toEqual([
			{
				id: 'rf_17',
				number: 'RF/26-27/000017',
				through: true,
				pill: 'success',
				status: 'rf_status_refunded',
				line: 'rf_res_row_gift_card{"number":"RF/26-27/000017"}',
				due: null,
			},
		]);
		expect(results[1]?.items[0]).toMatchObject({
			pill: 'danger',
			status: 'rf_status_failed',
			line: 'rf_res_row_refused{"number":"RF/26-27/000018","reason":"Invalid reference number"}',
			due: 'rf_res_row_due{"amount":"₹3250"}',
		});
		expect(results[3]?.items[0]?.line).toBe('rf_res_row_refused_plain{"number":"RF/26-27/000017"}');
		expect(results[4]?.items).toEqual([]);
		// Unanswered: the amber pill, with what is still due.
		const [late] = rowResults(
			{ share: '', rows: [row({ paymentId: 'pay_on2', backINR: 500 })] },
			[waiting],
			[],
			t,
			money,
		);
		expect(late?.items[0]).toMatchObject({
			pill: 'pending',
			line: 'rf_res_row_waiting{"number":"RF/26-27/000019"}',
		});
	});

	it('words the alert: what went through, what was refused or unanswered, what is still due and to whom', () => {
		expect(refundAlert([voucher(), refused], 'Priya Sharma', t, money)).toEqual({
			title: 'rf_res_title{"done":"rf_res_done_one{\\"count\\":1}","open":"rf_res_refused_one{\\"count\\":1}"}',
			detail: [
				'rf_res_went_gift_card{"amount":"₹1750"}',
				'rf_res_refused_line{"amount":"₹3250","reason":"Invalid reference number"}',
				'rf_res_due_to{"amount":"₹3250","payee":"Priya Sharma"}',
			].join(' '),
			next: 'rf_res_next',
		});
		const none = refundAlert(
			[refused, voucher({ ...(refused as object), id: 'rf_x', refusal: null }), waiting],
			'Priya',
			t,
			money,
		);
		expect(none.title).toBe(
			'rf_res_title{"done":"rf_res_done_none","open":"rf_res_refused_other{\\"count\\":2}; rf_res_waiting_one{\\"count\\":1}"}',
		);
		expect(none.detail).toContain('rf_res_refused_line_plain{"amount":"₹3250"}');
		expect(none.detail).toContain('rf_res_waiting_line{"amount":"₹500"}');
		const many = refundAlert([voucher(), voucher({ id: 'rf_2' }), waiting, waiting], 'Priya', t, money);
		expect(many.title).toBe(
			'rf_res_title{"done":"rf_res_done_other{\\"count\\":2}","open":"rf_res_waiting_other{\\"count\\":2}"}',
		);
	});

	it('says under the table what went back of what was paid and what is still due, the PayPal mark-up included', () => {
		expect(goneBack([voucher({ markupINR: 105 }), refused], 5_000, t, money)).toBe(
			'rf_res_gone_back{"back":"₹1855","paid":"₹5000","due":"₹3250"}',
		);
	});

	it('lists what happened: where each refund went, what is still waiting, and each voucher', () => {
		const payments = [{ id: 'pay_gc', giftCardDraws: [{ last4: 'CZQP' }, { last4: 'CZQP' }] }] as never;
		expect(happenedRows([voucher(), refused], payments, t, money)).toEqual([
			{
				done: true,
				title: 'rf_how_gift_card',
				text: 'rf_res_gift_card{"amount":"₹1750","cards":"CZQP"}',
			},
			{
				done: false,
				title: 'rf_change_payment_title',
				text: 'rf_res_payment_refused{"amount":"₹3250","reason":"Invalid reference number"}',
			},
			{
				done: false,
				title: 'rf_change_voucher_title',
				text: [
					'rf_res_voucher_refunded{"number":"RF/26-27/000017"}',
					'rf_res_voucher_open{"number":"RF/26-27/000018","receipt":"RC/26-27/000082","status":"rf_status_failed"}',
				].join(' '),
			},
		]);
		const rows = happenedRows(
			[
				voucher({ giftCardLots: [lot()] }),
				voucher({ id: 'rf_c', paymentId: 'pay_none' }),
				voucher({ id: 'rf_w', how: 'wallet', status: 'kept' }),
				voucher({ id: 'rf_b', how: 'bank_transfer' }),
				voucher({ ...(refused as object), refusal: null }),
				waiting,
			],
			[],
			t,
			money,
		);
		expect(rows.map((r) => [r.done, r.title, r.text.split('{')[0]])).toEqual([
			[true, 'rf_how_gift_card', 'rf_res_gift_card'],
			[true, 'rf_how_gift_card', 'rf_res_gift_card_plain'],
			[true, 'rf_change_wallet_title', 'rf_res_went_wallet'],
			[true, 'rf_change_payment_title', 'rf_res_went_bank_transfer'],
			[false, 'rf_change_payment_title', 'rf_res_payment_refused_plain'],
			[false, 'rf_change_payment_title', 'rf_res_payment_waiting'],
			[false, 'rf_change_voucher_title', 'rf_res_voucher_refunded'],
		]);
		expect(rows.at(-1)?.text).toContain('rf_res_voucher_kept');
		expect(rows.at(-1)?.text).toContain('"receipt":"—"');
		expect(happenedRows([voucher()], [], t, money).at(-1)?.done).toBe(true);
	});

	describe('a promotional gift card share whose promotion had ended: no lot is made (round 10, B10-PROMO)', () => {
		// ST-2612-000064 had its promotion (CZQP) ended before the refund: its voucher reads Refunded with no lot made.
		const promo = voucher({ giftCardLots: [] });
		const payments = [
			{
				id: 'pay_gc',
				giftCardDraws: [
					{ last4: 'AB12', lotKind: 'loaded', expiresOn: '2027-01-10' },
					{ last4: 'CZQP', lotKind: 'promotional', expiresOn: '2026-12-20' },
				],
			},
		] as never;

		it('never says Refunded or "back to the card" for it, in its row or the table’s line', () => {
			const table: RefundTable = {
				share: '',
				rows: [
					row({ kind: 'card', paidINR: 1_750, kept: { amountINR: 1_750, cards: 'CZQP' } }),
					row({ kind: 'rupee', paymentId: 'pay_on', paidINR: 3_250, backINR: 3_250 }),
				],
			};
			const results = rowResults(table, [promo, refused], [], t, money);
			expect(results.map((r) => r.backINR)).toEqual([0, 0]);
			const kept = {
				id: 'rf_17',
				number: 'RF/26-27/000017',
				through: true,
				pill: 'pending',
				status: 'rf_res_pill_kept',
				line: 'rf_res_row_gift_card_kept{"number":"RF/26-27/000017"}',
				due: null,
			};
			expect(results[0]?.items).toEqual([kept]);
			// On an ordinary card row too, and a voucher with nothing kept never shows on a kept row.
			const plain = rowResults(
				{ share: '', rows: [row({ kind: 'card', backINR: 1_750 }), table.rows[0]!] },
				[promo, voucher({ id: 'rf_old' })],
				[],
				t,
				money,
			);
			expect(plain[0]?.items.map((i) => i.status)).toEqual(['rf_res_pill_kept', 'rf_status_refunded']);
			expect(plain[1]?.items.map((i) => i.id)).toEqual(['rf_17']);
			expect(goneBack([promo, refused], 5_000, t, money)).toBe(
				'rf_res_gone_back_kept{"back":"₹0","paid":"₹5000","kept":"₹1750","due":"₹3250"}',
			);
		});

		it('words the alert, what happened and the toast as it is: not given back, naming the card', () => {
			const alert = refundAlert([promo, refused], 'Priya Sharma', t, money);
			expect(alert.title).toBe(
				'rf_res_title{"done":"rf_res_done_none","open":"rf_res_refused_one{\\"count\\":1}"}',
			);
			expect(alert.detail.split(' rf_')[0]).toBe('rf_res_kept_gift_card{"amount":"₹1750"}');
			expect(alert.detail).not.toContain('rf_res_went_gift_card');
			expect(happenedRows([promo, refused], payments, t, money).map((r) => r.text)).toEqual([
				'rf_res_gift_card_kept{"amount":"₹1750","cards":"CZQP","date":"20 Dec 2026"}',
				'rf_res_payment_refused{"amount":"₹3250","reason":"Invalid reference number"}',
				[
					'rf_res_voucher_not_given_back{"number":"RF/26-27/000017"}',
					'rf_res_voucher_open{"number":"RF/26-27/000018","receipt":"RC/26-27/000082","status":"rf_status_failed"}',
				].join(' '),
			]);
			// Without the payment's draws it still says so, without a card to name.
			expect(happenedRows([promo], [], t, money)[0]?.text).toBe('rf_res_kept_gift_card{"amount":"₹1750"}');
			expect(refundToast([promo, refused], t, money)?.message).toBe(
				'rf_res_kept_gift_card{"amount":"₹1750"} rf_toast_refused_line{"amount":"₹3250","reason":"Invalid reference number"}',
			);
		});

		it('splits a refund that put part back: that part back to its card, the promotional rest not given back', () => {
			const part = voucher({ giftCardLots: [lot({ backINR: 1_000 })] });
			expect(
				rowResults({ share: '', rows: [row({ kind: 'card', backINR: 1_000 })] }, [part], [], t, money)[0]
					?.items[0]?.status,
			).toBe('rf_status_refunded');
			expect(happenedRows([part], payments, t, money).map((r) => r.text)).toEqual([
				'rf_res_gift_card{"amount":"₹1000","cards":"AB12"}',
				'rf_res_gift_card_kept{"amount":"₹750","cards":"CZQP","date":"20 Dec 2026"}',
				'rf_res_voucher_refunded{"number":"RF/26-27/000017"}',
			]);
			expect(refundAlert([part], 'Priya', t, money).detail.split(' rf_res_due_to')[0]).toBe(
				'rf_res_went_gift_card{"amount":"₹1000"} rf_res_kept_gift_card{"amount":"₹750"}',
			);
			expect(goneBack([part], 1_750, t, money)).toBe(
				'rf_res_gone_back_kept{"back":"₹1000","paid":"₹1750","kept":"₹750","due":"₹0"}',
			);
			// Lots that hold more than the voucher never read as a negative share kept.
			expect(goneBack([voucher({ giftCardLots: [lot({ backINR: 2_000 })] })], 1_750, t, money)).toContain(
				'rf_res_gone_back{',
			);
		});
	});

	describe('B10-PROMO: promotional money given back to its card as promotional balance', () => {
		const promoLot = lot({ last4: 'CZQP', why: { rule: 'promotional' } });
		const payments = [
			{ id: 'pay_gc', giftCardDraws: [{ last4: 'CZQP', lotKind: 'promotional', expiresOn: '2027-03-31' }] },
		] as never;

		it('says it went back as promotional balance with the promotion’s date, never as money', () => {
			const back = voucher({ giftCardLots: [promoLot] });
			expect(
				rowResults({ share: '', rows: [row({ kind: 'card', backINR: 1_750 })] }, [back], [], t, money)[0]
					?.items[0],
			).toMatchObject({
				pill: 'success',
				status: 'rf_status_refunded',
				line: 'rf_res_row_gift_card_promo{"number":"RF/26-27/000017","date":"31 Mar 2027"}',
			});
			expect(happenedRows([back], payments, t, money).map((r) => r.text)).toEqual([
				'rf_res_gift_card_promo{"amount":"₹1750","cards":"CZQP","date":"31 Mar 2027"}',
				'rf_res_voucher_refunded{"number":"RF/26-27/000017"}',
			]);
			expect(refundAlert([back], 'Priya', t, money).detail.split(' rf_res_due_to')[0]).toBe(
				'rf_res_went_gift_card_promo{"amount":"₹1750","date":"31 Mar 2027"}',
			);
			expect(goneBack([back], 1_750, t, money)).toBe(
				'rf_res_gone_back{"back":"₹1750","paid":"₹1750","due":"₹0"}',
			);
		});

		it('names money and promotional balance apart when a refund gave back both', () => {
			const both = voucher({ amountINR: 2_750, giftCardLots: [lot({ backINR: 1_000 }), promoLot] });
			expect(happenedRows([both], payments, t, money).map((r) => r.text.split('{')[0])).toEqual([
				'rf_res_gift_card',
				'rf_res_gift_card_promo',
				'rf_res_voucher_refunded',
			]);
			expect(happenedRows([both], [], t, money)[0]?.text).toBe(
				'rf_res_gift_card{"amount":"₹1000","cards":"AB12"}',
			);
			expect(refundAlert([both], 'Priya', t, money).detail.split(' rf_res_due_to')[0]).toBe(
				'rf_res_went_gift_card{"amount":"₹1000"} rf_res_went_gift_card_promo{"amount":"₹1750","date":"31 Mar 2027"}',
			);
			expect(
				rowResults({ share: '', rows: [row({ kind: 'card', backINR: 2_750 })] }, [both], [], t, money)[0]
					?.items[0]?.line,
			).toBe('rf_res_row_gift_card{"number":"RF/26-27/000017"}');
		});
	});

	it('words the order page’s amber toast with the first refused voucher to open, and none when all went through', () => {
		expect(refundToast([voucher(), refused], t, money)).toEqual({
			title: 'rf_toast_refused_one{"count":1}',
			message:
				'rf_res_went_gift_card{"amount":"₹1750"} rf_toast_refused_line{"amount":"₹3250","reason":"Invalid reference number"}',
			fix: { label: 'rf_res_open{"number":"RF/26-27/000018"}', link: '/accounts/refund-vouchers/rf_18' },
		});
		const both = refundToast(
			[refused, voucher({ ...(refused as object), id: 'rf_x', refusal: null }), waiting],
			t,
			money,
		);
		expect(both?.title).toBe('rf_toast_refused_other{"count":2}');
		expect(both?.message).toContain('rf_toast_refused_line_plain{"amount":"₹3250"}');
		expect(both?.message).toContain('rf_toast_waiting_line{"amount":"₹500"}');
		expect(refundToast([waiting], t, money)?.title).toBe('rf_toast_waiting_one{"count":1}');
		expect(refundToast([waiting, waiting], t, money)?.title).toBe('rf_toast_waiting_other{"count":2}');
		expect(refundToast([voucher()], t, money)).toBeNull();
	});
});
