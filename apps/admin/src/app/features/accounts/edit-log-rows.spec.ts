import { describe, expect, it } from 'vitest';

import { editLogHistory, editLogRows, logWhen } from './edit-log-rows';
import { historyWhen } from './voucher-history';

import type { EditLogEntry } from '@saha-textile/contracts';

/** Q11's table from a document's audit rows. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}${JSON.stringify(params)}` : key);
const inr = (value: number) => `₹${value}`;
const at = '2026-11-25T05:11:00.000Z';
const entry = (action: string, patch: Partial<EditLogEntry> = {}): EditLogEntry => ({
	at,
	who: 'Meera',
	role: 'Store manager',
	action,
	diffs: [],
	metadata: {},
	...patch,
});

describe('the edit log rows (Q11)', () => {
	it('writes when as day, month and time', () => {
		expect(logWhen(at)).toMatch(/^25 Nov \d{2}:\d{2}$/);
	});

	it('names the role the first time a person appears, and the system as System', () => {
		const rows = editLogRows(
			[
				entry('creditNote.draft', { metadata: { from: 'R1' } }),
				entry('creditNote.save'),
				entry('creditNote.print', { who: 'Sudip', role: null }),
				entry('creditNote.posted', {
					who: null,
					role: null,
					metadata: {
						stock: [{ sku: 'BAN-3', quantity: 1 }],
						outputTaxINR: 222.86,
						inputTaxINR: 0,
						refund: 'due',
						totalINR: 4680,
					},
				}),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.who, r.what, r.after])).toEqual([
			['Meera (Store manager)', 'log_drafted', 'log_from_return{"number":"R1"}'],
			['Meera', 'log_saved', '—'],
			['Sudip', 'log_printed', 'PDF'],
			[
				'log_system',
				'log_posted',
				'log_posted_stock{"items":"+1 BAN-3"} · log_posted_tax{"amount":"₹222.86"} · log_posted_refund_due{"amount":"₹4680"}',
			],
		]);
	});

	it('gives each changed field its own row with before and after', () => {
		const rows = editLogRows(
			[
				entry('creditNote.save', {
					diffs: [
						{ field: 'quantity:Cotton Handloom Saree', before: 1, after: 0 },
						{ field: 'reason', before: 'Damaged', after: null },
					],
				}),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.what, r.field, r.before, r.after])).toEqual([
			['log_edited', 'Cotton Handloom Saree · log_field_qty', '1', '0'],
			['log_edited', 'log_field_reason', 'Damaged', '—'],
		]);
	});

	it('shows the amounts of a draft worked out again as money, with what they were', () => {
		const diffs = [
			{ field: 'taxable', before: 951.43, after: 951.42 },
			{ field: 'total', before: 1_000, after: 999 },
		];
		const rows = editLogRows([entry('creditNote.save', { who: null, role: null, diffs })], t, inr);
		expect(rows.map((r) => [r.who, r.field, r.before, r.after])).toEqual([
			['log_system', 'log_field_taxable', '₹951.43', '₹951.42'],
			['log_system', 'log_field_total', '₹1000', '₹999'],
		]);
	});

	it('words drafts of each kind, issue, refusals, cancels, refunds, debit notes, locks and anything else', () => {
		const rows = editLogRows(
			[
				entry('creditNote.draft', { metadata: { kind: 'price_adjustment' } }),
				entry('creditNote.draft'),
				entry('creditNote.issue', { metadata: { number: 'CN/1' } }),
				entry('creditNote.posted', {
					metadata: { stock: [], outputTaxINR: 4.76, inputTaxINR: 156, refund: 'kept', totalINR: 100 },
				}),
				entry('orderReturn.print'),
				entry('creditNote.cancel_refused', { metadata: { why: ['superAdmin', 'monthFiled'] } }),
				entry('creditNote.cancel', { metadata: { reason: 'Wrong invoice' } }),
				entry('creditNote.refund', { metadata: { reference: 'UTR1' } }),
				// B7-ED5: reversed, or its money recorded coming back.
				entry('creditNote.refund_reversed', { metadata: { reference: 'REF-CN2', reason: 'Typed by mistake' } }),
				entry('creditNote.refund_came_back', { metadata: { reason: 'Account closed' } }),
				entry('debitNote.issue', { metadata: { number: 'DN/1', reason: 'Filed' } }),
				entry('document.lock.take_over', { diffs: [{ field: 'holder', before: 'Meera', after: 'Owner' }] }),
				entry('document.lock.take_over'),
				entry('document.lock.ask_release'),
				entry('creditNote.delete'),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.what, r.field, r.before, r.after, r.why])).toEqual([
			['log_drafted', '—', '—', 'cn_kind_price_adjustment', '—'],
			['log_drafted', '—', '—', 'cn_kind_goods_returned', '—'],
			['log_issued', 'log_field_number', '—', 'CN/1', '—'],
			[
				'log_posted',
				'log_field_books',
				'—',
				'log_posted_tax{"amount":"₹4.76"} · log_posted_input_tax{"amount":"₹156"} · log_posted_refund_kept{"amount":"₹100"}',
				'—',
			],
			['log_printed', '—', '—', 'PDF', '—'],
			['log_tried_cancel', '—', '—', 'log_refused{"why":"log_refused_superAdmin, log_refused_monthFiled"}', '—'],
			['log_cancelled', '—', '—', '—', 'Wrong invoice'],
			['log_refunded', 'log_field_refund', '—', 'UTR1', '—'],
			[
				'log_refund_reversed',
				'log_field_refund',
				'log_refund_paid · REF-CN2',
				'log_refund_due',
				'Typed by mistake',
			],
			['log_refund_came_back', 'log_field_refund', 'log_refund_paid · —', 'log_refund_due', 'Account closed'],
			['log_debit_note', 'log_field_number', '—', 'DN/1', 'Filed'],
			['log_took_over', '—', 'Meera', 'Owner', '—'],
			['log_took_over', '—', '—', '—', '—'],
			['log_asked_release', '—', '—', '—', '—'],
			['creditNote.delete', '—', '—', '—', '—'],
		]);
	});

	it('says what an undone credit note took off the gift card again, and what was no longer there', () => {
		const rows = editLogRows(
			[
				entry('debitNote.issue', {
					metadata: { number: 'DN/1', reason: 'Filed', promoTakenBackINR: 500, promoNotTakenBackINR: 375 },
				}),
				entry('debitNote.issue', { metadata: { number: 'DN/2', reason: 'Filed', promoNotTakenBackINR: 875 } }),
				entry('creditNote.cancel', { metadata: { reason: 'Wrong', promoTakenBackINR: 875 } }),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.what, r.field, r.after, r.why])).toEqual([
			['log_debit_note', 'log_field_number', 'DN/1', 'Filed'],
			[
				'log_debit_note',
				'log_field_promo',
				'log_promoTakenBackINR{"amount":"₹500"} · log_promoNotTakenBackINR{"amount":"₹375"}',
				'—',
			],
			['log_debit_note', 'log_field_number', 'DN/2', 'Filed'],
			['log_debit_note', 'log_field_promo', 'log_promoNotTakenBackINR{"amount":"₹875"}', '—'],
			['log_cancelled', '—', '—', 'Wrong'],
			['log_cancelled', 'log_field_promo', 'log_promoTakenBackINR{"amount":"₹875"}', '—'],
		]);
	});

	it('words a refund voucher’s issue, the gateway’s answer, retries, payment by hand and prints', () => {
		const rows = editLogRows(
			[
				entry('refundVoucher.issue', { metadata: { reason: 'order_cancelled', number: 'RF/1' } }),
				entry('refundVoucher.outcome', { who: null, metadata: { how: 'gateway', status: 'failed' } }),
				entry('refundVoucher.retry', { diffs: [{ field: 'status', before: 'failed', after: 'refunded' }] }),
				entry('refundVoucher.by_hand'),
				entry('refundVoucher.print'),
				// Owner, 7 Dec 2026: the buyer's request for the wallet, on a voucher and on a credit note.
				entry('refundVoucher.buyer_asked', { metadata: { how: 'whatsapp', words: 'Keep it' } }),
				entry('creditNote.buyer_asked', { metadata: { how: 'phone', words: 'Hold it for me' } }),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.what, r.field, r.before, r.after])).toEqual([
			['log_rf_issued_order_cancelled', 'log_field_number', '—', 'RF/1'],
			['log_rf_outcome_gateway_failed', '—', '—', '—'],
			['log_rf_retry', 'log_field_status', 'rf_status_failed', 'rf_status_refunded'],
			['log_rf_by_hand', 'log_field_status', '—', '—'],
			['log_printed', '—', '—', 'PDF'],
			['log_buyer_asked', 'rf_asked_how_whatsapp', '—', '“Keep it”'],
			['log_buyer_asked', 'rf_asked_how_phone', '—', '“Hold it for me”'],
		]);
	});

	it('gives the gateway’s own words as the Why of a refusal and of a retry it refused again (B7-RF3)', () => {
		const rows = editLogRows(
			[
				entry('refundVoucher.outcome', {
					who: null,
					metadata: { how: 'gateway', status: 'failed', refusal: 'Invalid reference number' },
				}),
				entry('refundVoucher.retry', {
					diffs: [{ field: 'status', before: 'failed', after: 'failed' }],
					metadata: { refusal: 'Card expired' },
				}),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.what, r.why])).toEqual([
			['log_rf_outcome_gateway_failed', 'Invalid reference number'],
			['log_rf_retry', 'Card expired'],
		]);
	});

	it('words a self-invoice’s draft, edits, issue, payment, voucher, prints and cancel (D2, D3)', () => {
		const rows = editLogRows(
			[
				entry('selfInvoice.create', { metadata: { supplier: 'Bose Properties', what: 'Shop rent' } }),
				entry('selfInvoice.save'),
				entry('selfInvoice.save', {
					diffs: [
						{ field: 'taxable', before: 60_000, after: 50_000 },
						{ field: 'what', before: 'Shop rent', after: 'Goods transport' },
					],
				}),
				entry('selfInvoice.delete'),
				entry('selfInvoice.issue', { metadata: { number: 'SI/2', late: true } }),
				entry('selfInvoice.issue', { metadata: { number: 'SI/3', late: false } }),
				entry('selfInvoice.issue', {
					metadata: { number: 'SI/4', late: true, besides: 'SI/3', reason: 'A second shop' },
				}),
				entry('selfInvoice.pay', { diffs: [{ field: 'paidINR', before: 0, after: 60_000 }] }),
				entry('paymentVoucher.issue', { metadata: { number: 'PV/7', against: 'SI/2' } }),
				entry('selfInvoice.print'),
				entry('paymentVoucher.print'),
				entry('selfInvoice.cancel_refused', { metadata: { why: 'only_super_admin' } }),
				entry('selfInvoice.cancel', { metadata: { reason: 'Typed twice' } }),
				entry('paymentVoucher.cancel', { metadata: { reason: 'Paid twice' } }),
				entry('paymentVoucher.cancel_refused', { metadata: { why: 'month_locked' } }),
			],
			t,
			inr,
		);
		expect(rows.map((r) => [r.what, r.field, r.before, r.after, r.why])).toEqual([
			['log_drafted', '—', '—', 'Bose Properties · Shop rent', '—'],
			['log_saved', '—', '—', '—', '—'],
			['log_edited', 'log_field_taxable', '₹60000', '₹50000', '—'],
			['log_edited', 'log_field_what', 'Shop rent', 'Goods transport', '—'],
			['log_deleted_draft', '—', '—', '—', '—'],
			['log_issued', 'log_field_number', '—', 'SI/2', 'si_late'],
			['log_issued', 'log_field_number', '—', 'SI/3', '—'],
			// Issued beside another of the same supplier, rule and month: late, and which one and why.
			[
				'log_issued',
				'log_field_number',
				'—',
				'SI/4',
				'si_late · log_si_besides{"number":"SI/3","reason":"A second shop"}',
			],
			['log_paid', 'log_field_paid', '₹0', '₹60000', '—'],
			['log_pv_issued', 'log_field_number', '—', 'PV/7', 'log_pv_against{"number":"SI/2"}'],
			['log_printed', '—', '—', 'PDF', '—'],
			['log_printed', '—', '—', 'PDF', '—'],
			['log_tried_cancel', '—', '—', 'log_refused{"why":"si_problem_only_super_admin"}', '—'],
			['log_cancelled', '—', '—', '—', 'Typed twice'],
			['log_cancelled', '—', '—', '—', 'Paid twice'],
			['log_tried_cancel', '—', '—', 'log_refused{"why":"si_problem_month_locked"}', '—'],
		]);
	});
});

describe("the document History (B9-HIST: the voucher page's History on every document page)", () => {
	const history = (entries: EditLogEntry[]) => editLogHistory(entries, t, inr);

	it('writes one step per entry: icon, what, when as vouchers write it, who, and each change and reason', () => {
		const steps = history([
			entry('creditNote.draft', { metadata: { kind: 'price_adjustment' } }),
			entry('creditNote.save', {
				diffs: [
					{ field: 'reason', before: 'Goodwill discount', after: 'Pull in the pallu' },
					{ field: 'quantity:Teal Saree', before: 2, after: 1 },
				],
			}),
			entry('creditNote.issue', { metadata: { number: 'CN/26-27/000002' } }),
			entry('creditNote.posted', {
				who: null,
				role: null,
				metadata: { stock: [], outputTaxINR: 11.9, inputTaxINR: 0, refund: 'due', totalINR: 250 },
			}),
		]);
		expect(steps.map((s) => [s.icon, s.what, s.when, s.who])).toEqual([
			['ri-file-text-line', 'log_drafted', historyWhen(at), 'Meera'],
			['ri-edit-line', 'log_edited', historyWhen(at), 'Meera'],
			['ri-check-line', 'log_issued', historyWhen(at), 'Meera'],
			['ri-check-line', 'log_posted', historyWhen(at), 'vh_the_app'],
		]);
		expect(steps.map((s) => s.lines)).toEqual([
			['cn_kind_price_adjustment'],
			[
				'vh_field_changed{"field":"log_field_reason","before":"Goodwill discount","after":"Pull in the pallu"}',
				'vh_field_changed{"field":"Teal Saree · log_field_qty","before":"2","after":"1"}',
			],
			['vh_field_set{"field":"log_field_number","after":"CN/26-27/000002"}'],
			[
				'vh_field_set{"field":"log_field_books","after":"log_posted_tax{\\"amount\\":\\"₹11.9\\"} · log_posted_refund_due{\\"amount\\":\\"₹250\\"}"}',
			],
		]);
	});

	it("says a payment voucher's cancel with its status, its “Against …” as a plain line, and a why as the reason", () => {
		const steps = history([
			entry('paymentVoucher.issue', { metadata: { number: 'PV/25-26/000012', against: 'PE/25-26/000004' } }),
			entry('paymentVoucher.cancel', {
				diffs: [{ field: 'status', before: 'paid', after: 'cancelled' }],
				metadata: { reason: 'UPI failed, money never left' },
			}),
			entry('selfInvoice.cancel', {
				diffs: [
					{ field: 'status', before: 'issued', after: 'cancelled' },
					{ field: 'note', before: null, after: 'x' },
				],
				metadata: { reason: 'Wrong supplier' },
			}),
			entry('creditNote.cancel', { metadata: { reason: 'Typed twice' } }),
		]);
		expect(steps.map((s) => [s.icon, s.lines])).toEqual([
			[
				'ri-check-line',
				[
					'vh_field_set{"field":"log_field_number","after":"PV/25-26/000012"}',
					'log_pv_against{"number":"PE/25-26/000004"}',
				],
			],
			[
				'ri-arrow-go-back-line',
				[
					'vh_field_changed{"field":"log_field_status","before":"pv_status_paid","after":"pv_status_cancelled"}',
					'vh_reason{"reason":"UPI failed, money never left"}',
				],
			],
			[
				'ri-arrow-go-back-line',
				[
					'vh_field_changed{"field":"log_field_status","before":"si_status_issued","after":"si_status_cancelled"}',
					'vh_reason{"reason":"Wrong supplier"}',
				],
			],
			['ri-arrow-go-back-line', ['vh_reason{"reason":"Typed twice"}']],
		]);
	});

	it("gives each kind of step the voucher History's icon, a refusal its warning, and the rest a plain one", () => {
		const icons = history([
			entry('refundVoucher.print'),
			entry('refundVoucher.buyer_asked', { metadata: { how: 'whatsapp', words: 'Keep it' } }),
			entry('refundVoucher.retry', { diffs: [{ field: 'status', before: 'failed', after: 'refunded' }] }),
			entry('refundVoucher.outcome', { metadata: { how: 'gateway', status: 'failed', refusal: 'Invalid ref' } }),
			entry('refundVoucher.outcome', { metadata: { how: 'wallet', status: 'refunded' } }),
			entry('document.lock.take_over', { diffs: [{ field: 'holder', before: 'Meera', after: 'Sudip' }] }),
			entry('selfInvoice.delete'),
			entry('something.new'),
		]);
		expect(icons.map((s) => [s.icon, s.lines])).toEqual([
			['ri-printer-line', ['PDF']],
			['ri-chat-1-line', ['vh_field_set{"field":"rf_asked_how_whatsapp","after":"“Keep it”"}']],
			[
				'ri-refresh-line',
				[
					'vh_field_changed{"field":"log_field_status","before":"rf_status_failed","after":"rf_status_refunded"}',
				],
			],
			['ri-error-warning-line', ['vh_reason{"reason":"Invalid ref"}']],
			['ri-check-line', []],
			['ri-information-line', ['Meera → Sudip']],
			['ri-information-line', []],
			['ri-information-line', []],
		]);
	});

	it('names the GST we bear on a commercial credit note, which lowers no output tax (date rules, QG)', () => {
		const posted = { number: 'CC/1', stock: [], outputTaxINR: 0, gstBorneINR: 250, refund: 'due', totalINR: 5250 };
		const rows = editLogRows([entry('creditNote.posted', { metadata: posted })], t, inr);
		expect(rows.map((r) => r.after)).toEqual([
			'log_posted_gst_borne{"amount":"₹250"} · log_posted_refund_due{"amount":"₹5250"}',
		]);
	});
});
