import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';

import { OrderStatusPopup } from './order-status-popup';
import { RefundByHandPopup } from '../../accounts/refund-by-hand-popup';

import type { AdminOrderDetail } from '@saha-textile/contracts';

/**
 * Brief "Refunds, fees and draft entries" B7-RF3 (owner, 22 Dec 2026: "Yes, as drawn"; picture r7-rf3-result): Cancel
 * and refund once the server answered with a refund the gateway refused. The popup stays open on what happened, with
 * Close · Pay by bank transfer · Try again; when every refund went through it closes as before.
 */

const giftCard = {
	id: 'pay_gc',
	method: 'giftCard',
	state: 'received',
	amountINR: 1_750,
	receiptNumber: 'RC/26-27/000081',
	gateway: null,
	giftCardDraws: [{ last4: 'CZQP' }],
};
const online = {
	id: 'pay_on',
	method: 'gateway',
	state: 'received',
	amountINR: 3_250,
	receiptNumber: 'RC/26-27/000082',
	gateway: { id: 'ccavenue', attemptId: 'a', reference: '110000000064', requestId: null },
};
const detail = {
	order: {
		id: 'ord_1',
		orderNumber: 'ST-2612-000064',
		status: 'processing',
		revision: 4,
		buyer: { name: 'Priya Sharma' },
		lines: [{ quantity: 2 }],
	},
	payments: [giftCard, online],
	shipments: [],
	allowedNext: [{ to: 'cancelled', allowed: true, reason: null, needs: [], warning: null, tells: [] }],
} as unknown as AdminOrderDetail;
const voucher = (patch: Record<string, unknown> = {}) => ({
	id: 'rf_17',
	number: 'RF/26-27/000017',
	paymentId: 'pay_gc',
	how: 'gift_card',
	status: 'refunded',
	refusal: null,
	amountINR: 1_750,
	markupINR: 0,
	receiptNumber: 'RC/26-27/000081',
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
	// What the server says may be done with a refusal (core-domain `refundVoucherActions`).
	actions: ['ask_gateway', 'pay_by_bank'],
});

/** The pop-up reads the order again as it opens (owner, 23 Dec 2026) and offers its steps when that read is back. */
const settled = () => new Promise<void>((done) => setTimeout(done));
async function begin(popup: OrderStatusPopup, order: unknown) {
	popup.start(order as AdminOrderDetail);
	await settled();
	popup.pickStatus({ value: 'cancelled' } as never);
}

async function setup(
	options: {
		answer?: unknown[];
		retry?: 'refunded' | 'failed' | 'down';
		after?: 'sent' | 'waiting' | 'failed' | 'none' | 'down';
		byHand?: unknown;
	} = {},
) {
	const close = vi.fn();
	const refunds = {
		cancelAndRefund: vi.fn(() => of(options.answer ?? [voucher(), refused])),
		retry: vi.fn(() =>
			options.retry === 'down'
				? throwError(() => ({ error: { error: { message: 'refund_voucher_already_refunded' } } }))
				: of({
						...refused,
						status: options.retry ?? 'refunded',
						refusal: options.retry === 'failed' ? 'E31' : null,
					}),
		),
		setOff: vi.fn(() => of({ rows: [] })),
	};
	const orders = {
		// Until the cancel is answered the server has the order as the page shows it; then the one with its history.
		detail: vi.fn((_id: string) =>
			!popup.answered()
				? of(popup.detail())
				: options.after === 'down'
					? throwError(() => new Error('down'))
					: of({
							order: {
								history: [
									{
										kind: 'status',
										to: 'processing',
										messages: [{ channel: 'email', went: 'sent' }],
									},
									{
										kind: 'status',
										to: 'cancelled',
										messages:
											options.after === 'none'
												? []
												: [
														{
															channel: 'email',
															template: 'order_cancelled',
															went: options.after ?? 'sent',
														},
													],
									},
								],
							},
						}),
		),
	};
	const starts: unknown[][] = [];
	const modals = {
		open: vi.fn(() => ({
			componentInstance: { start: async (...args: unknown[]) => (starts.push(args), []) },
			result:
				options.byHand === undefined ? Promise.reject(new Error('dismissed')) : Promise.resolve(options.byHand),
		})),
	};
	const router = { navigate: vi.fn(async () => true) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderStatusPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: { rf_res_due_to: '{{amount}} is still due to {{payee}}.' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: modals },
			{ provide: Router, useValue: router },
			{ provide: OrdersGateway, useValue: orders },
			{ provide: RefundVouchersGateway, useValue: refunds },
			{ provide: LedgerGateway, useValue: { chart: () => of({ groups: [], ledgers: [] }) } },
			// The person holds every permission a step can ask (the pop-up greys a step they may not make).
			{
				provide: AuthStore,
				useValue: { permissions: () => ['order.update', 'order.ship', 'order.cancel', 'refund.action'] },
			},
		],
	});
	const fixture = TestBed.createComponent(OrderStatusPopup);
	const popup: OrderStatusPopup = fixture.componentInstance;
	await begin(popup, detail);
	orders.detail.mockClear();
	return { fixture, popup, close, refunds, orders, modals, router, starts };
}

describe('Cancel and refund after the server answered (B7-RF3)', () => {
	it('reads nothing before the answer, and has nothing to retry or pay', async () => {
		const { popup, refunds, modals } = await setup();
		expect([popup.answered(), popup.alert(), popup.resultTable(), popup.resultRows(), popup.firstOpen()]).toEqual([
			false,
			null,
			null,
			null,
			null,
		]);
		await popup.retryOpen();
		await popup.payByBank();
		// An answer with nothing left open has nothing to act on either.
		popup.answer.set([voucher()] as never);
		await popup.retryOpen();
		await popup.payByBank();
		expect(refunds.retry).not.toHaveBeenCalled();
		expect(modals.open).not.toHaveBeenCalled();
	});

	it('names the order when the buyer has no name, and nobody before the popup has an order', async () => {
		const { popup } = await setup();
		await begin(popup, { ...detail, order: { ...detail.order, buyer: null } });
		popup.answer.set([refused] as never);
		expect(popup.alert()?.detail).toContain('is still due to ST-2612-000064.');
		const fresh = TestBed.createComponent(OrderStatusPopup).componentInstance;
		expect(fresh.happened().map((row) => row.text)).toHaveLength(2);
		fresh.answer.set([refused] as never);
		expect(fresh.alert()?.detail).toContain('is still due to .');
	});

	it('stays open on what happened when the gateway refused one refund, the cancel email named', async () => {
		const { fixture, popup, close, orders } = await setup();
		await popup.save();
		expect(close).not.toHaveBeenCalled();
		expect(popup.answered()).toBe(true);
		expect(popup.firstOpen()?.id).toBe('rf_18');
		expect(popup.alert()?.title).toContain('rf_res_title');
		expect(popup.resultTable()?.share).toContain('rf_res_gone_back');
		expect(popup.resultRows()?.map((row) => row.backINR)).toEqual([1_750, 0]);
		await vi.waitFor(() => expect(popup.emailed()).toBe(true));
		expect(orders.detail).toHaveBeenCalledWith('ord_1');
		expect(popup.happened().map((row) => [row.done, row.title.replace(/^en\./, '')])).toEqual([
			[true, 'rf_change_order_title'],
			[true, 'rf_how_gift_card'],
			[false, 'rf_change_payment_title'],
			[false, 'rf_change_voucher_title'],
			[true, 'rf_change_customer_title'],
		]);
		fixture.detectChanges();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelector('.alert.alert-warning b')?.textContent).toContain('rf_res_title');
		expect(el.textContent).toContain('rf_res_refunds');
		expect(el.textContent).toContain('rf_res_what_happened');
		// The status chooser, reason, note and comment are saved, so they are gone.
		expect(el.querySelector('#cancel_reason')).toBeNull();
		expect(el.querySelector('#status_comment')).toBeNull();
		expect(el.querySelector('ul.dropdown-menu')).toBeNull();
		const footer = [...el.querySelectorAll('.modal-footer button')].map((b) => b.textContent?.trim());
		expect(footer).toEqual(['close', 'rf_pay_by_bank', 'rf_try_again']);
		// The header's × closes on the answer too, so the order page reads the order again.
		el.querySelector<HTMLButtonElement>('.modal-header .btn-close')?.click();
		expect(close).toHaveBeenCalledWith([voucher(), refused]);
	});

	it('names no email when none went, it was refused or still waits, or the order could not be read, and offers only what the voucher allows now', async () => {
		for (const after of ['none', 'failed', 'waiting', 'down'] as const) {
			const { popup } = await setup({ after });
			await popup.save();
			await new Promise((resolve) => setTimeout(resolve));
			expect(popup.emailed()).toBe(false);
			expect(popup.happened().at(-1)?.title).toContain('rf_change_voucher_title');
		}
		// A bank refund still to send, and a gateway that hasn't answered: never paid by bank until it has (23 Dec 2026).
		for (const [patch, offered] of [
			[
				{ how: 'bank_transfer', status: 'to_send', actions: ['send', 'pay_by_bank'] },
				['close', 'rf_pay_by_bank', 'rf_send_now'],
			],
			[{ status: 'waiting_for_gateway', actions: ['ask_gateway'] }, ['close', 'rf_ask_gateway_again']],
			[{ how: 'wallet', status: 'failed', actions: [] }, ['close']],
		] as const) {
			const { popup, fixture } = await setup({ answer: [voucher({ ...refused, ...patch })] });
			await popup.save();
			fixture.detectChanges();
			const footer = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.modal-footer button')];
			expect(footer.map((b) => b.textContent?.trim())).toEqual(offered);
		}
	});

	it('tries the gateway again: refused again it stays open with the new words, accepted it closes', async () => {
		const again = await setup({ retry: 'failed' });
		await again.popup.save();
		await again.popup.retryOpen();
		expect(again.refunds.retry).toHaveBeenCalledWith('rf_18');
		expect(again.popup.firstOpen()?.refusal).toBe('E31');
		expect(again.close).not.toHaveBeenCalled();
		const down = await setup({ retry: 'down' });
		// The admin's own words: a code is only known by the words it has.
		speak('en');
		await down.popup.save();
		await down.popup.retryOpen();
		expect(down.popup.error()).toBe('This refund has already gone back.');
		const ok = await setup();
		await ok.popup.save();
		await ok.popup.retryOpen();
		expect(ok.close).toHaveBeenCalledWith([voucher(), { ...refused, status: 'refunded', refusal: null }]);
	});

	it('pays it by bank transfer in the voucher page’s own popup, and closes once it went through', async () => {
		const closed = await setup();
		await closed.popup.save();
		await closed.popup.payByBank();
		expect(closed.modals.open).toHaveBeenCalledWith(RefundByHandPopup, { centered: true });
		expect(closed.starts).toEqual([['rf_18']]);
		expect(closed.close).not.toHaveBeenCalled();
		const paid = await setup({ byHand: { ...refused, how: 'bank_transfer', status: 'refunded', refusal: null } });
		await paid.popup.save();
		await paid.popup.payByBank();
		expect(paid.close).toHaveBeenCalledWith([
			voucher(),
			{ ...refused, how: 'bank_transfer', status: 'refunded', refusal: null },
		]);
	});

	it('opens a refused voucher from its row, closing on the answer first; Close closes on it too', async () => {
		const { popup, close, router } = await setup();
		await popup.save();
		popup.openVoucher('rf_18');
		expect(close).toHaveBeenCalledWith([voucher(), refused]);
		expect(router.navigate).toHaveBeenCalledWith(['/accounts/refund-vouchers', 'rf_18']);
		popup.closeResult();
		expect(close).toHaveBeenCalledTimes(2);
	});

	it("B10-PROMO screens: the order's promotional money in the table, What this changes, the result and What happened", async () => {
		const promo = (last4: string, amountINR: number, expiresOn: string) => ({
			lotId: `gcl_${last4}`,
			cardId: `gc_${last4}`,
			last4,
			lotKind: 'promotional',
			amountINR,
			expiresOn,
			refundedINR: 0,
		});
		const { fixture, popup } = await setup({ answer: [refused] });
		await begin(popup, {
			...detail,
			order: {
				...detail.order,
				giftCardDiscounts: [promo('PHMQ', 1_000, '2099-03-31'), promo('OLDX', 300, '2026-01-01')],
			},
			payments: [online],
		});
		// Not the gift card payment's: nothing of it is counted there.
		expect(popup.giftCardRefund()).toBeNull();
		expect(popup.refundTable()?.rows.map((r) => [r.kind, r.backINR, r.promo?.last4 ?? null])).toEqual([
			['card', 1_000, 'PHMQ'],
			['card', 0, 'OLDX'],
			['rupee', 3_250, null],
		]);
		expect(popup.promoChanges().map((line) => line.replace(/^en\./, ''))).toEqual([
			'rf_change_promo_back',
			'rf_change_gift_card_kept',
		]);
		fixture.detectChanges();
		const before = (fixture.nativeElement as HTMLElement).textContent ?? '';
		for (const word of ['rf_sub_promo', 'gc_split_until_promo', 'rf_change_promo_back'])
			expect(before).toContain(word);
		await popup.save();
		expect(popup.resultRows()?.map((row) => [row.backINR, row.items.map((item) => item.status)])).toEqual([
			[1_000, ['rf_res_pill_promo_back']],
			[0, ['rf_res_pill_kept']],
			[0, ['rf_status_failed']],
		]);
		expect(popup.happened().map((row) => row.text.replace(/^en\./, ''))).toContain('rf_res_gift_card_promo');
		fixture.detectChanges();
		expect((fixture.nativeElement as HTMLElement).textContent).toContain('rf_res_pill_promo_back');
	});

	it('B10-PROMO: says a promotion that ended is not given back, before the press and after it', async () => {
		const draw = (last4: string, lotKind: string, amountINR: number, expiresOn = '2027-03-31') => ({
			lotId: `lot_${last4}`,
			cardId: `gc_${last4}`,
			last4,
			lotKind,
			amountINR,
			expiresOn,
			refundedINR: 0,
		});
		// ST-2612-000064 with its promotion (CZQP) ended on 20 Dec: the server names no lot for it.
		const { fixture, popup } = await setup({
			answer: [voucher({ giftCardLots: [], date: '2026-12-23' }), refused],
		});
		await begin(popup, {
			...detail,
			payments: [{ ...giftCard, giftCardDraws: [draw('CZQP', 'promotional', 1_750, '2026-12-20')] }, online],
			giftCardRefunds: { pay_gc: [] },
		});
		expect(popup.giftCardRefund()).toEqual({ backINR: 0, keptINR: 1_750, cards: 'CZQP' });
		expect(popup.refundTable()?.rows.map((r) => [r.kind, r.backINR, r.kept?.amountINR ?? null])).toEqual([
			['card', 0, 1_750],
			['rupee', 3_250, null],
		]);
		fixture.detectChanges();
		const before = (fixture.nativeElement as HTMLElement).textContent ?? '';
		for (const word of ['rf_change_gift_card_kept', 'rf_gift_card_kept', 'rf_gift_card_kept_why'])
			expect(before).toContain(word);
		// No promise of a new lot, nor "Back to the card".
		expect(before).not.toMatch(/rf_change_gift_card(?!_kept)/);
		expect(before).not.toContain('rf_gift_card_back');
		await popup.save();
		expect(popup.resultRows()?.map((row) => row.backINR)).toEqual([0, 0]);
		expect(popup.alert()?.detail).toContain('rf_res_kept_gift_card');
		expect(popup.alert()?.detail).not.toContain('rf_res_went_gift_card');
		expect(popup.resultTable()?.share).toContain('rf_res_gone_back_kept');
		expect(popup.happened()[1]?.text).toContain('rf_res_gift_card_kept');
		fixture.detectChanges();
		const after = (fixture.nativeElement as HTMLElement).textContent ?? '';
		expect(after).toContain('rf_res_pill_kept');
		expect(after).not.toContain('rf_status_refunded');
		// A promotion still running comes back to its card as promotional balance, beside a card's own money.
		const promoLot = {
			cardId: 'gc_CZQP',
			last4: 'CZQP',
			paidINR: 750,
			backINR: 750,
			until: '2027-03-31',
			why: { rule: 'promotional' },
		};
		const ownLot = {
			...promoLot,
			cardId: 'gc_AB12',
			last4: 'AB12',
			paidINR: 1_000,
			backINR: 1_000,
			why: { rule: 'card_date', cardExpiresOn: '2027-03-31' },
		};
		const mixed = await setup();
		await begin(mixed.popup, {
			...detail,
			payments: [
				{ ...giftCard, giftCardDraws: [draw('AB12', 'loaded', 1_000), draw('CZQP', 'promotional', 750)] },
				online,
			],
			giftCardRefunds: { pay_gc: [ownLot, promoLot] },
		});
		expect(mixed.popup.giftCardRefund()).toEqual({ backINR: 1_750, keptINR: 0, cards: '' });
		mixed.fixture.detectChanges();
		const both = (mixed.fixture.nativeElement as HTMLElement).textContent ?? '';
		expect(both).toMatch(/rf_change_gift_card(?!_kept)/);
		expect(both).toContain('gc_split_until_promo');
		expect(both).not.toContain('rf_change_gift_card_kept');
	});

	it('closes at once with the green toast’s answer when every refund went through', async () => {
		const { popup, close } = await setup({ answer: [voucher(), voucher({ id: 'rf_k', status: 'kept' })] });
		await popup.save();
		expect(close).toHaveBeenCalledWith([voucher(), voucher({ id: 'rf_k', status: 'kept' })]);
		expect(popup.answered()).toBe(false);
	});
});
