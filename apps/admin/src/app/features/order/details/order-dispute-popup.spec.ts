import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { ORDER_REFUSALS, saysRefusals } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderDisputePopup } from './order-dispute-popup';

import type { AdminOrderDetail, PaymentDispute } from '@saha-textile/contracts';

/** Wallet brief W14, W16 and W18: the dispute popups. */

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;
const paypal = {
	id: 'pay_pp',
	method: 'gateway',
	currency: 'GBP',
	amount: 96.04,
	amountINR: 10_180,
	gateway: { id: 'paypal', reference: '3XK4' },
};
const detail = (payments: unknown[] = [paypal]) =>
	({ order: { id: 'ord_1', orderNumber: 'ST-2611-881068' }, payments }) as unknown as AdminOrderDetail;
const dispute = (patch: Record<string, unknown> = {}) =>
	({
		id: 'pdp_1',
		orderNumber: 'ST-2611-881068',
		paymentId: 'pay_pp',
		caseId: 'PP-D-27184',
		kind: 'dispute',
		status: 'open',
		currency: 'GBP',
		amount: 96.04,
		heldINR: 10_291,
		walletHeldINR: 4_680,
		recoveries: [],
		close: null,
		version: 2,
		openedOn: '2026-11-30',
		...patch,
	}) as unknown as PaymentDispute;
const preview = {
	owedINR: 10_180,
	walletINR: 4_680,
	advanceINR: 0,
	creditNoteINR: 0,
	receivableINR: 5_500,
	differenceINR: 111,
};

/** What the date box of a step holds. */
const DAY = '2026-12-18';

function setup(options: { fail?: unknown; previewFail?: boolean; lang?: string; onlyTills?: boolean } = {}) {
	const close = vi.fn();
	const answer = () => (options.fail ? throwError(() => options.fail) : of({ id: 'pdp_1' }));
	const orders = {
		recordDispute: vi.fn(answer),
		confirmDispute: vi.fn(answer),
		closeDispute: vi.fn(answer),
		recoverDispute: vi.fn(answer),
		writeOffDispute: vi.fn(answer),
		lostPreview: vi.fn(() => (options.previewFail ? throwError(() => ({ status: 0 })) : of(preview))),
	};
	const chart = vi.fn(() =>
		of({
			groups: [
				{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
				{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
			],
			ledgers: [
				...(options.onlyTills ? [] : [{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true }]),
				{ id: 'led_till', name: 'Till at Baranagar', groupId: 'g_cash', active: true },
			],
			// R4-18: a cash box of a location the person doesn't work at.
			othersCashBoxes: ['led_till'],
		}),
	);
	const documents = [
		{ kind: 'creditNote', id: 'cn_1', number: 'CN/26-27/000044', status: null },
		{ kind: 'creditNote', id: 'cn_2', number: 'CN/26-27/000045', status: 'cancelled' },
		{ kind: 'refundVoucher', id: 'rf_1', number: null, status: null },
	];
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: ReturnsGateway, useValue: { view: () => of({ documents }) } },
			{ provide: LedgerGateway, useValue: { chart } },
			{
				provide: TranslocoService,
				useValue: { translate: saysRefusals(t), getActiveLang: () => options.lang ?? 'en' },
			},
		],
	});
	TestBed.overrideComponent(OrderDisputePopup, { set: { imports: [], template: '' } });
	const popup = TestBed.createComponent(OrderDisputePopup).componentInstance;
	popup.openedOn.set(DAY);
	popup.on.set(DAY);
	return { popup, orders, chart, close };
}

describe('the dispute popups (wallet brief W14, W16, W18)', () => {
	it('takes a payment back by Record payment’s method cards and instrument list (W18, V3.3)', async () => {
		const lost = dispute({ status: 'lost', close: { receivableINR: 5_500, on: '2026-12-18' } });
		const { popup, orders } = setup();
		await popup.start('recovery', detail(), lost);
		const bank = {
			id: 'pm_bank',
			kind: 'bankTransfer',
			systemKey: null,
			name: { en: 'Bank transfer', bn: 'ব্যাংক ট্রান্সফার' },
			label: 'into',
			instruments: [{ id: 'bnk_hdfc', path: ['HDFC current ··4521'], places: [], bankAccount: true, off: null }],
			off: null,
		};
		popup.choices.set([bank] as never);
		expect([popup.fromMethods(), popup.ledgerList(), popup.recoveryKind(), popup.referenceLabel()]).toEqual([
			true,
			false,
			null,
			'dpp_reference',
		]);
		popup.reference.set('600412873310');
		expect(popup.canSave()).toBe(false);
		popup.onPick({ method: bank, methodId: 'pm_bank', instrumentId: 'bnk_hdfc', ready: true } as never);
		expect([popup.recoveryKind(), popup.referenceLabel(), popup.canSave()]).toEqual([
			'bankTransfer',
			'ord_reference_bankTransfer',
			true,
		]);
		expect(popup.changes()[0]?.text).toContain('|HDFC current ··4521|');
		popup.place.set('loc_behala');
		popup.paid.set('2200');
		await popup.save();
		expect(orders.recoverDispute).toHaveBeenCalledWith('pdp_1', {
			version: 2,
			amountINR: 2_200,
			on: DAY,
			reference: '600412873310',
			method: 'bankTransfer',
			methodId: 'pm_bank',
			instrumentId: 'bnk_hdfc',
			placeLocationId: 'loc_behala',
		});
		// Cash has no instrument: the method's own name stands for where it went, and the reference is plain.
		const cash = {
			...bank,
			id: 'pm_cash',
			kind: 'cash',
			name: { en: 'Cash', bn: '' },
			label: null,
			instruments: [],
		};
		popup.onPick({ method: cash, methodId: 'pm_cash', instrumentId: null, ready: true } as never);
		expect([popup.referenceLabel(), popup.changes()[0]?.text]).toEqual([
			'ord_reference',
			expect.stringContaining('|Cash|'),
		]);
		// Nothing picked yet: the books' ledger it would have been, none here.
		popup.onPick({ method: null, methodId: null, instrumentId: null, ready: false });
		expect([popup.recoveryKind(), popup.changes()[0]?.text]).toEqual([null, expect.stringContaining('|—|')]);
		// No methods set up here: the books' cash and bank list again.
		popup.choices.set(null);
		expect([popup.ledgerList(), popup.recoveryKind(), popup.referenceLabel()]).toEqual([
			true,
			null,
			'dpp_reference',
		]);
		// In বাংলা, a method's Bengali name.
		const bn = setup({ lang: 'bn' });
		await bn.popup.start('recovery', detail(), lost);
		bn.popup.choices.set([bank] as never);
		bn.popup.onPick({
			method: { ...bank, instruments: [] },
			methodId: 'pm_bank',
			instrumentId: null,
			ready: true,
		} as never);
		expect(bn.popup.changes()[0]?.text).toContain('|ব্যাংক ট্রান্সফার|');
	});

	it('reads nothing typed as ₹0, saves nothing while busy, and settles a lost case with no credit note', async () => {
		const { popup, orders } = setup();
		expect(popup.payment()).toBeNull();
		await popup.start('confirm', detail(), dispute({ status: 'draft', heldINR: null }));
		popup.fee.set('');
		popup.feeGst.set('');
		expect(popup.changes()[0]?.text).toContain('₹0');
		popup.held.set('10291');
		popup.busy.set(true);
		expect(popup.canSave()).toBe(false);
		popup.busy.set(false);
		await popup.start('close', detail(), dispute({ heldINR: null }));
		expect(popup.changes()[0]?.text).toContain('₹0');
		await popup.chooseOutcome('lost');
		await popup.save();
		expect(orders.closeDispute).toHaveBeenLastCalledWith('pdp_1', expect.objectContaining({ creditNoteId: null }));
	});

	it('records a case by hand with PayPal’s figures, asking the bank only when it took the money from the bank', async () => {
		const { popup, orders, chart, close } = setup();
		await popup.start('record', detail(), null);
		expect([popup.currency(), popup.what(), popup.rate(), popup.canSave()]).toEqual([
			'GBP',
			'dsp_what_dispute',
			null,
			false,
		]);
		popup.caseId.set(' PP-D-27184 ');
		popup.amount.set('96.04');
		popup.held.set('10,291');
		popup.reason.set(' Item not received ');
		expect(popup.rate()).toBe(107.15);
		expect(popup.rateWords(107.15)).toContain('dpp_rate');
		expect(popup.changes().map((c) => c.icon)).toEqual(['ri-book-2-line', 'ri-file-list-3-line']);
		await popup.chooseMoneyFrom('bank');
		await popup.chooseMoneyFrom('bank');
		expect([chart.mock.calls.length, popup.canSave()]).toEqual([1, false]);
		popup.bankLedgerId.set('led_hdfc');
		popup.fee.set('');
		popup.feeGst.set('');
		await popup.save();
		expect(orders.recordDispute).toHaveBeenCalledWith('ord_1', {
			heldINR: 10_291,
			feeINR: 0,
			feeGstINR: 0,
			gstInvoice: false,
			moneyFrom: 'bank',
			bankLedgerId: 'led_hdfc',
			note: '',
			caseId: 'PP-D-27184',
			kind: 'dispute',
			gatewayReason: 'Item not received',
			openedOn: DAY,
			amount: 96.04,
		});
		expect(close).toHaveBeenCalledWith({ id: 'pdp_1' });
		await popup.chooseMoneyFrom('gateway_balance');
		expect(popup.canSave()).toBe(true);
	});

	it('confirms a draft with the rupees PayPal took; the wallet hold shows when there is one', async () => {
		const { popup, orders } = setup();
		await popup.start('confirm', detail(), dispute({ status: 'draft', heldINR: null }));
		expect(popup.canSave()).toBe(false);
		popup.held.set('10291');
		expect(popup.changes().map((c) => c.icon)).toEqual([
			'ri-book-2-line',
			'ri-wallet-3-line',
			'ri-file-list-3-line',
		]);
		await popup.save();
		expect(orders.confirmDispute).toHaveBeenCalledWith(
			'pdp_1',
			expect.objectContaining({ version: 2, heldINR: 10_291 }),
		);
	});

	it('records won with what came back, or lost with its settlement read before it is saved', async () => {
		const { popup, orders } = setup();
		await popup.start('close', detail(), dispute());
		expect(popup.notes().map((n) => n.id)).toEqual(['cn_1']);
		expect(popup.canSave()).toBe(false);
		popup.back.set('10,228');
		expect(popup.changes().map((c) => c.icon)).toEqual([
			'ri-book-2-line',
			'ri-wallet-3-line',
			'ri-file-list-3-line',
		]);
		popup.feeBack.set('');
		popup.feeGstBack.set('');
		await popup.save();
		expect(orders.closeDispute).toHaveBeenLastCalledWith('pdp_1', {
			outcome: 'won',
			version: 2,
			on: DAY,
			backINR: 10_228,
			feeBackINR: 0,
			feeGstBackINR: 0,
			note: '',
		});
		popup.outcome.set('lost');
		expect(popup.changes()).toEqual([]);
		await popup.chooseOutcome('lost');
		expect(popup.changes().map((c) => c.icon)).toEqual(['ri-wallet-3-line', 'ri-user-line', 'ri-file-list-3-line']);
		await popup.chooseCreditNote('cn_1');
		expect(orders.lostPreview).toHaveBeenLastCalledWith('pdp_1', 'cn_1');
		await popup.save();
		expect(orders.closeDispute).toHaveBeenLastCalledWith('pdp_1', {
			outcome: 'lost',
			version: 2,
			on: DAY,
			creditNoteId: 'cn_1',
			note: '',
		});
		await popup.chooseCreditNote('');
		expect(orders.lostPreview).toHaveBeenLastCalledWith('pdp_1', null);
		// A settlement with nothing from the wallet and nothing owed, and a case with no wallet hold.
		popup.preview.set({ ...preview, walletINR: 0, receivableINR: 0 });
		expect(popup.changes().map((c) => c.icon)).toEqual(['ri-file-list-3-line']);
		popup.dispute.set(dispute({ walletHeldINR: 0 }));
		await popup.chooseOutcome('won');
		expect(popup.changes().map((c) => c.icon)).toEqual(['ri-book-2-line', 'ri-file-list-3-line']);
		const down = setup({ previewFail: true }).popup;
		await down.start('close', detail(), dispute());
		await down.chooseOutcome('lost');
		expect([down.preview(), down.error()]).toEqual([null, 'ord_action_failed']);
	});

	it('offers no other location’s cash box for money paid back, and says so when nothing else is left (R4-18)', async () => {
		const lost = dispute({ status: 'lost', close: { receivableINR: 5_500, on: '2026-12-18' }, recoveries: [] });
		for (const onlyTills of [false, true]) {
			const { popup } = setup({ onlyTills });
			await popup.start('recovery', detail(), lost);
			expect([popup.ledgersOf().map((l) => l.id), popup.noBoxHere()]).toEqual([
				onlyTills ? [] : ['led_hdfc'],
				onlyTills,
			]);
		}
	});

	it('takes a payment back into a cash or bank ledger, never more than is owed, and asks a write-off with a reason', async () => {
		const lost = dispute({
			status: 'lost',
			close: { receivableINR: 5_500, on: '2026-12-18' },
			recoveries: [{ amountINR: 2_200 }],
		});
		const { popup, orders } = setup();
		await popup.start('recovery', detail(), lost);
		expect([popup.owing(), popup.paid(), popup.ledgersOf().map((l) => l.id)]).toEqual([
			3_300,
			'3300',
			['led_hdfc'],
		]);
		expect(popup.changes()).toHaveLength(1);
		popup.bankLedgerId.set('led_hdfc');
		popup.reference.set('UTR6004');
		expect(popup.canSave()).toBe(true);
		popup.paid.set('4000');
		expect(popup.canSave()).toBe(false);
		popup.paid.set('');
		expect([popup.canSave(), popup.changes()[0]?.text]).toEqual([false, expect.stringContaining('₹3,300')]);
		popup.paid.set('2200');
		await popup.save();
		expect(orders.recoverDispute).toHaveBeenCalledWith('pdp_1', {
			version: 2,
			amountINR: 2_200,
			on: DAY,
			ledgerId: 'led_hdfc',
			reference: 'UTR6004',
		});
		const writeOff = setup();
		await writeOff.popup.start('writeOff', detail(), lost);
		expect(writeOff.popup.changes().map((c) => c.icon)).toEqual(['ri-book-2-line', 'ri-task-line']);
		writeOff.popup.writeOffReason.set('Too short');
		expect(writeOff.popup.canSave()).toBe(false);
		writeOff.popup.writeOffReason.set(' Customer unreachable after three reminders ');
		await writeOff.popup.save();
		expect(writeOff.orders.writeOffDispute).toHaveBeenCalledWith('pdp_1', {
			version: 2,
			reason: 'Customer unreachable after three reminders',
		});
		// No case (a stand-in): owing nothing, and the order's number in the words.
		writeOff.popup.dispute.set(null);
		expect(writeOff.popup.owing()).toBe(0);
	});

	it('says a refusal in its own words, finds the PayPal payment, and reads days, money and rupees', async () => {
		const refused = setup({ fail: { error: { error: { issues: [{ code: 'payment_dispute_changed' }] } } } });
		await refused.popup.start('confirm', detail(), dispute({ status: 'draft' }));
		refused.popup.held.set('10291');
		await refused.popup.save();
		expect(refused.popup.error()).toBe(ORDER_REFUSALS.en['ret_problem_payment_dispute_changed']);
		const down = setup({ fail: { status: 0 } });
		await down.popup.start('confirm', detail(), dispute({ status: 'draft' }));
		down.popup.held.set('10291');
		await down.popup.save();
		expect(down.popup.error()).toBe('ord_action_failed');
		// Not busy: nothing to save.
		down.popup.held.set('');
		await down.popup.save();
		expect(down.orders.confirmDispute).toHaveBeenCalledTimes(1);
		const other = setup().popup;
		await other.start('record', detail([{ ...paypal, id: 'pay_other' }]), dispute({ paymentId: 'pay_gone' }));
		expect(other.payment()?.id).toBe('pay_other');
		await other.start('record', detail([]), null);
		expect([other.payment(), other.currency()]).toEqual([null, 'INR']);
		expect([other.day('2026-11-30'), other.moneyIn(1), other.inr(5_500)]).toEqual(['30 Nov 2026', '₹1', '₹5,500']);
	});
});
