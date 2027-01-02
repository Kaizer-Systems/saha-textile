import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { OrderDisputes } from './order-disputes';

import type { PaymentDispute } from '@saha-textile/contracts';

/** Wallet brief W13–W17: the dispute blocks inside the order's Payments card. */

const t = (key: string, params?: Record<string, unknown>) =>
	key === 'dsp_reason_MERCHANDISE_OR_SERVICE_NOT_RECEIVED'
		? 'Item not received'
		: params && Object.keys(params).length
			? `${key}(${Object.values(params).join('|')})`
			: key;

const base = {
	id: 'pdp_1',
	orderId: 'ord_1',
	orderNumber: 'ST-2611-881068',
	paymentId: 'pay_pp',
	gateway: 'paypal',
	caseId: 'PP-D-27184',
	kind: 'dispute',
	source: 'webhook',
	status: 'draft',
	gatewayReason: 'MERCHANDISE_OR_SERVICE_NOT_RECEIVED',
	openedOn: '2026-11-30',
	currency: 'GBP',
	amount: 96.04,
	heldINR: null,
	feeINR: 0,
	feeGstINR: 0,
	gstInvoice: false,
	moneyFrom: 'gateway_balance',
	walletHeldINR: 4_680,
	close: null,
	recoveries: [],
	writeOff: null,
	version: 0,
	createdAt: '2026-11-30T05:12:00.000Z',
	confirmedAt: null,
	confirmedBy: null,
} as unknown as PaymentDispute;
const of = (patch: Record<string, unknown>) => ({ ...base, ...patch }) as unknown as PaymentDispute;
const payment = { id: 'pay_pp', amount: 96.04, currency: 'GBP' };

let lang = 'en';

function setup() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [{ provide: TranslocoService, useValue: { translate: t, getActiveLang: () => lang } }],
	});
	TestBed.overrideComponent(OrderDisputes, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OrderDisputes);
	fixture.componentRef.setInput('disputes', []);
	fixture.componentRef.setInput('payments', [payment]);
	fixture.componentRef.setInput('staff', new Map([['adm_1', 'Meera']]));
	return fixture.componentInstance;
}

describe('the dispute blocks (wallet brief W13–W17)', () => {
	it('says how each payment back came and where it landed, as W17 draws it (W18)', () => {
		const card = setup();
		const close = { outcome: 'lost', on: '2026-12-18', receivableINR: 5_500 };
		const back = (patch: Record<string, unknown>) => ({
			amountINR: 1_000,
			on: '2027-01-04',
			reference: '600412873310',
			...patch,
		});
		const lines = (recoveries: unknown[]) => card.owed(of({ status: 'lost', close, recoveries }))?.lines ?? [];
		const upi = back({
			method: 'upi',
			methodName: { en: 'UPI', bn: 'ইউপিআই' },
			instrumentName: 'HDFC Bank ··4410',
		});
		expect(lines([upi])[0]).toMatch(
			/: dsp_owed_paid_into\(₹1,000\|UPI\|HDFC Bank ··4410\) · ord_reference_bankTransfer 600412873310$/,
		);
		// Wallet brief v5: a payment back with a receipt can print it; one without, and the write-off line, can't.
		const owing = card.owed(
			of({
				status: 'lost',
				close,
				recoveries: [back({ receiptNumber: 'RC/26-27/000502' }), back({})],
				writeOff: {
					amountINR: 1,
					reason: 'Unreachable',
					requestedAt: '2027-01-06T05:00:00.000Z',
					requestedBy: null,
					approvedAt: null,
				},
			}),
		);
		expect(owing?.receipts).toEqual([0, null, null]);
		const emitted: unknown[] = [];
		card.act.subscribe((action) => emitted.push(action));
		card.printReceipt(base, 0);
		expect(emitted).toEqual([{ kind: 'printReceipt', dispute: base, index: 0 }]);
		// Its receipt, last, as W17 draws it.
		expect(lines([{ ...upi, receiptNumber: 'RC/26-27/000502' }])[0]).toMatch(/600412873310 · RC\/26-27\/000502$/);
		expect(lines([back({ receiptNumber: 'RC/26-27/000503' })])[0]).toMatch(
			/dsp_owed_paid\(₹1,000\|600412873310\) · RC\/26-27\/000503$/,
		);
		lang = 'bn';
		expect(lines([upi])[0]).toContain('dsp_owed_paid_into(₹1,000|ইউপিআই|HDFC Bank ··4410)');
		expect(
			lines([back({ method: 'card', methodName: { en: 'Card', bn: '' }, instrumentName: 'Plutus 2' })])[0],
		).toContain('dsp_owed_paid_into(₹1,000|Card|Plutus 2) · ord_reference_card 600412873310');
		lang = 'en';
		expect(lines([back({ method: 'cash', methodName: null, instrumentName: null })])[0]).toMatch(
			/: dsp_owed_paid_by\(₹1,000\|ord_method_cash\) · 600412873310$/,
		);
		// One recorded before W18, from the books' list: its amount and reference only.
		expect(lines([back({})])[0]).toMatch(/: dsp_owed_paid\(₹1,000\|600412873310\)$/);
	});

	it('words a draft: how it came, why, how much and the wallet held', () => {
		const card = setup();
		expect([card.pill(base), card.title(base), card.reason(base)]).toEqual([
			'pending',
			'dsp_what_dispute PP-D-27184',
			'Item not received',
		]);
		expect(card.facts(base).map((f) => f.label)).toEqual([
			'dsp_fact_reported',
			'dsp_fact_reason',
			'dsp_fact_disputed',
			'dsp_fact_wallet',
		]);
		expect(card.facts(of({ source: 'scheduled', walletHeldINR: 0 })).map((f) => f.value)).toEqual([
			expect.stringContaining('dsp_reported_scheduled'),
			'Item not received',
			expect.stringContaining('dsp_disputed_whole'),
		]);
		// A reason with no words of its own shows as the gateway gave it, or a dash.
		expect([card.reason(of({ gatewayReason: 'Torn' })), card.reason(of({ gatewayReason: '' }))]).toEqual([
			'Torn',
			'—',
		]);
	});

	it('words a discarded draft: the case, and who discarded it, when and why', () => {
		const card = setup();
		const discard = { at: '2026-12-01T05:35:00.000Z', by: 'adm_1', reason: 'Not our payment' };
		const earlier = { ...discard, by: null, reason: 'Told twice' };
		const gone = of({ status: 'discarded', walletHeldINR: 0, discards: [earlier, discard] });
		expect(card.pill(gone)).toBe('cancelled');
		const facts = card.facts(gone);
		expect(facts.map((f) => f.label)).toEqual(['dsp_fact_case', 'dsp_fact_discarded']);
		expect(facts[1]?.value).toMatch(/^dsp_by_line\(.+\|Meera\): “Not our payment”$/);
		// One that came back with news is a draft like any other.
		expect(card.facts(of({ discards: [discard] })).map((f) => f.label)).not.toContain('dsp_fact_discarded');
		expect(card.facts(of({ status: 'discarded', walletHeldINR: 0 })).map((f) => f.label)).toEqual([
			'dsp_fact_case',
		]);
	});

	it('words an open case: what PayPal holds and from where, its fee, and who confirmed it', () => {
		const card = setup();
		const open = of({
			status: 'open',
			heldINR: 10_291,
			feeINR: 1_250,
			feeGstINR: 225,
			gstInvoice: true,
			confirmedAt: '2026-11-30T05:35:00.000Z',
			confirmedBy: 'adm_1',
			amount: 50,
		});
		const facts = card.facts(open);
		expect(card.pill(open)).toBe('awaiting_for_approval');
		expect(facts.map((f) => f.label)).toEqual([
			'dsp_fact_case',
			'dsp_fact_disputed',
			'dsp_fact_held',
			'dsp_fact_fee',
			'dsp_fact_wallet',
			'dsp_fact_confirmed',
		]);
		expect(facts[1]?.value).toContain('dsp_disputed_part');
		expect(facts[2]?.value).toContain('dsp_held_balance');
		expect(facts[3]?.value).toContain('dsp_fee_gst');
		expect(facts[5]?.value).toContain('Meera');
		const bank = card.facts(
			of({
				status: 'open',
				heldINR: 10_291,
				moneyFrom: 'bank',
				kind: 'chargeback',
				confirmedBy: 'adm_9',
				confirmedAt: '2026-11-30T05:35:00.000Z',
			}),
		);
		expect(bank.find((f) => f.label === 'dsp_fact_held')?.value).toContain('dsp_held_bank');
		expect(bank.find((f) => f.label === 'dsp_fact_fee')?.value).toBe('₹0');
		expect(bank.find((f) => f.label === 'dsp_fact_confirmed')?.value).toContain('—');
		// Its payment not among the order's (a stand-in): the whole amount.
		const lone = setup();
		TestBed.runInInjectionContext(() => undefined);
		expect(lone.facts(of({ paymentId: 'pay_x' })).find((f) => f.label === 'dsp_fact_disputed')?.value).toContain(
			'dsp_disputed_whole',
		);
	});

	it('words how it ended, and what a lost case leaves owing with payments back and a write-off', () => {
		const card = setup();
		const won = of({
			status: 'won',
			close: { outcome: 'won', on: '2026-12-18', backINR: 10_228, differenceINR: 63 },
		});
		expect(card.pill(won)).toBe('success');
		expect(card.facts(won).at(-1)?.value).toBe('dsp_settled_back(₹10,228) · dsp_settled_exchange(₹63)');
		expect(card.owed(won)).toBeNull();
		const close = {
			outcome: 'lost',
			on: '2026-12-18',
			walletINR: 4_680,
			advanceINR: 0,
			creditNoteINR: 0,
			receivableINR: 5_500,
			differenceINR: -111,
		};
		const lost = of({ status: 'lost', close });
		expect(card.pill(lost)).toBe('danger');
		expect(card.facts(lost).at(-1)?.value).toBe(
			'dsp_settled_wallet(₹4,680) · dsp_settled_owed(₹5,500) · dsp_settled_exchange(₹111)',
		);
		expect(card.owed(lost)).toEqual({ left: 5_500, lines: [], receipts: [], asked: false, written: false });
		const asked = of({
			status: 'lost',
			close,
			recoveries: [{ amountINR: 2_200, on: '2027-01-04', reference: 'UTR600412873310' }],
			writeOff: {
				amountINR: 3_300,
				reason: 'Unreachable',
				requestedAt: '2027-01-06T05:00:00.000Z',
				requestedBy: 'adm_1',
				approvedAt: null,
			},
		});
		expect(card.owed(asked)).toEqual({
			left: 3_300,
			lines: [
				expect.stringContaining('dsp_owed_paid(₹2,200|UTR600412873310)'),
				expect.stringContaining('dsp_owed_waiting'),
			],
			receipts: [null, null],
			asked: true,
			written: false,
		});
		const written = of({
			status: 'lost',
			close,
			recoveries: [{ amountINR: 2_200, on: '2027-01-04', reference: 'UTR600412873310' }],
			writeOff: {
				amountINR: 3_300,
				reason: 'Unreachable',
				requestedAt: '2027-01-06T05:00:00.000Z',
				requestedBy: null,
				approvedAt: '2027-01-07T05:00:00.000Z',
				on: '2027-01-07',
			},
		});
		expect(card.owed(written)).toMatchObject({ left: 0, asked: false, written: true });
		expect(card.owed(of({ status: 'lost', close: { ...close, receivableINR: 0 } }))).toBeNull();
		expect(card.owed(of({ status: 'lost' }))).toBeNull();
		expect(card.inr(5_500)).toBe('₹5,500');
	});
});
