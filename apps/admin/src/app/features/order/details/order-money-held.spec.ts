import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CASH_SHORT } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { ORDER_REFUSALS, saysRefusals } from '@core/orders/order-refusals.testing';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderGiveBack } from './order-give-back';
import { OrderMoneyHeld, openGiveBack } from './order-money-held';

import type { RefundRowChoice } from '@core/accounts/refund-choice';
import type { AdminOrderDetail, ChartOfAccounts } from '@saha-textile/contracts';

const t = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;

const pay = (id: string, method: string, amountINR: number, over: Record<string, unknown> = {}) => ({
	id,
	method,
	amountINR,
	state: 'received',
	receiptNumber: `RV/${id}`,
	...over,
});
const detail = (over: Record<string, unknown> = {}, order: Record<string, unknown> = {}) =>
	({
		order: {
			id: 'ord_1',
			orderNumber: 'ST-2612-257560',
			revision: 7,
			buyer: { kind: 'customer', customerId: 'cus_1', name: 'Ananya Sen' },
			addresses: { delivery: { fullName: 'Delivery Name' } },
			moneyLeft: { amountINR: 2100, since: '2026-12-22T00:44:00.000Z', choice: 'hold', settledAt: null },
			...order,
		},
		payments: [pay('p1', 'upi', 6300)],
		...over,
	}) as unknown as AdminOrderDetail;

const chart = {
	groups: [
		{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
		{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
	],
	ledgers: [
		{ id: 'l_bank', groupId: 'g_bank', active: true },
		{ id: 'l_cash', groupId: 'g_cash', active: true },
	],
} as unknown as ChartOfAccounts;

describe('the Held card (Order to Invoice brief, picture 3)', () => {
	function card(permissions: string[] = ['order.index', 'refund.action'], query: Record<string, string> = {}) {
		const open = vi.fn();
		const navigate = vi.fn(() => Promise.resolve(true));
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: NgbModal, useValue: { open } },
				{ provide: Router, useValue: { navigate } },
				{ provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
				{ provide: TranslocoService, useValue: { translate: t } },
				{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			],
		});
		TestBed.overrideComponent(OrderMoneyHeld, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(OrderMoneyHeld);
		return { fixture, c: fixture.componentInstance, open, navigate };
	}

	it('shows money still held, and nothing once it is settled or none is left', () => {
		const { fixture, c } = card();
		fixture.componentRef.setInput('detail', detail());
		expect(c.held()?.amountINR).toBe(2100);
		expect([c.name(), c.first(), c.rights().giveBack]).toEqual(['Ananya Sen', 'Ananya', true]);
		for (const left of [
			{
				amountINR: 2100,
				since: '2026-12-22T00:44:00.000Z',
				choice: 'wallet',
				settledAt: '2026-12-22T01:00:00.000Z',
			},
			{ amountINR: 0, since: '2026-12-22T00:44:00.000Z', choice: 'hold', settledAt: null },
			null,
		]) {
			fixture.componentRef.setInput('detail', detail({}, { moneyLeft: left }));
			expect(c.held()).toBeNull();
		}
		// A cancelled order's money goes back with its cancel.
		fixture.componentRef.setInput('detail', detail({}, { status: 'cancelled' }));
		expect(c.held()).toBeNull();
	});

	it('names the buyer from the delivery address, and words the card by who looks and whose money it is', () => {
		const { fixture, c } = card(['order.index', 'order.edit']);
		fixture.componentRef.setInput('detail', detail({}, { buyer: null }));
		// Order › Edit alone may not give money back: the card says who can, and shows no button (OA-07, OA-18).
		expect([c.name(), c.rights().giveBack, c.bodyKey()]).toEqual(['Delivery Name', false, 'mh_body_look']);
		fixture.componentRef.setInput('detail', detail({}, { buyer: null, addresses: {} }));
		expect([c.name(), c.first()]).toEqual(['', '']);
		// A guest's money can only be refunded; a business's waits on the business's page (OA-08, OA-19).
		const full = card(['order.index', 'refund.action', 'order.create']);
		full.fixture.componentRef.setInput('detail', detail({}, { buyer: { name: 'Guest', kind: 'person' } }));
		expect([full.c.bodyKey(), full.c.rights().wallet, full.c.rights().another]).toEqual([
			'mh_body_guest',
			false,
			false,
		]);
		full.fixture.componentRef.setInput(
			'detail',
			detail({}, { buyer: { name: 'Nandini Boutique', kind: 'business', businessId: 'biz_1' } }),
		);
		expect([full.c.bodyKey(), full.c.rights().wallet, full.c.rights().another]).toEqual([
			'mh_body_business',
			true,
			true,
		]);
		full.fixture.componentRef.setInput('detail', detail({}, { buyer: { name: 'Asha', customerId: 'cus_1' } }));
		expect([full.c.bodyKey(), full.c.rights().wallet, full.c.rights().another]).toEqual(['mh_body', true, true]);
	});

	it('opens "Give back" on the way pressed, and says so once the money went back', async () => {
		const { fixture, c, open } = card();
		fixture.componentRef.setInput('detail', detail());
		const start = vi.fn(() => Promise.resolve());
		const changed = vi.fn();
		c.changed.subscribe(changed);
		open.mockReturnValueOnce({ componentInstance: { start }, result: Promise.resolve(true) });
		await c.giveBack('wallet');
		expect(start).toHaveBeenCalledWith(detail(), 'wallet');
		expect(changed).toHaveBeenLastCalledWith(true);
		// Closed without giving anything back: the page still reads the order again (OA-05).
		open.mockReturnValueOnce({ componentInstance: { start }, result: Promise.reject(new Error('dismissed')) });
		await c.giveBack('own');
		expect(changed).toHaveBeenLastCalledWith(false);
	});

	it('"Use it for another item" opens Create order with the held money (picture 4)', () => {
		const { fixture, c, navigate } = card();
		fixture.componentRef.setInput('detail', detail());
		c.useForAnother();
		expect(navigate).toHaveBeenCalledWith(['/order/create'], { queryParams: { heldFrom: 'ord_1' } });
	});

	it('offers "Use it for another item" only to those who may also make orders (round 4, Q1)', () => {
		const another = (permissions?: string[]) => {
			const made = card(permissions);
			made.fixture.componentRef.setInput('detail', detail());
			return made.c.rights().another;
		};
		expect(another()).toBe(false);
		expect(another(['order.index', 'refund.action', 'order.create'])).toBe(true);
		expect(another(['order.create'])).toBe(false);
	});

	it('scrolls to the card once when the page was opened at it (round 4, show=held)', () => {
		vi.useFakeTimers();
		const target = document.createElement('div');
		target.id = 'money_held';
		target.scrollIntoView = vi.fn();
		document.body.appendChild(target);
		try {
			const opened = card(undefined, { show: 'held' });
			opened.fixture.componentRef.setInput('detail', detail({}, { moneyLeft: null }));
			TestBed.tick();
			vi.runAllTimers();
			expect(target.scrollIntoView).not.toHaveBeenCalled();
			opened.fixture.componentRef.setInput('detail', detail());
			TestBed.tick();
			vi.runAllTimers();
			expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
			opened.fixture.componentRef.setInput('detail', detail({}, { revision: 8 }));
			TestBed.tick();
			vi.runAllTimers();
			expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
			const plain = card();
			plain.fixture.componentRef.setInput('detail', detail());
			TestBed.tick();
			vi.runAllTimers();
			expect(target.scrollIntoView).toHaveBeenCalledTimes(1);
			target.remove();
			const gone = card(undefined, { show: 'held' });
			gone.fixture.componentRef.setInput('detail', detail());
			TestBed.tick();
			expect(() => vi.runAllTimers()).not.toThrow();
		} finally {
			target.remove();
			vi.useRealTimers();
		}
	});
});

describe('the "Give back" pop-up', () => {
	afterEach(() => setDateLanguage('en'));

	function popup(
		post: () => unknown = () => of({}),
		chartOf: () => unknown = () => of(chart),
		// The order as the server holds it when the pop-up reads it again after a "changed meanwhile".
		fresh: () => unknown = () => of(detail({ payments: [pay('w1', 'wallet', 6300)] }, { revision: 8 })),
	) {
		const http = { post: vi.fn(post) };
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		const notifier = { showError: vi.fn() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: HttpClient, useValue: http },
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: LedgerGateway, useValue: { chart: vi.fn(chartOf) } },
				{ provide: AuthStore, useValue: { permissions: signal(['order.index', 'refund.action']) } },
				{ provide: OrdersGateway, useValue: { detail: vi.fn(fresh) } },
				{ provide: NotificationService, useValue: notifier },
				{ provide: TranslocoService, useValue: { translate: saysRefusals(t) } },
			],
		});
		TestBed.overrideComponent(OrderGiveBack, { set: { imports: [], template: '' } });
		const c = TestBed.createComponent(OrderGiveBack).componentInstance;
		return { c, http, modal, notifier };
	}

	it('starts every rupee row on the way the card named, and the own way as it is', async () => {
		const { c } = popup();
		expect([c.amount(), c.table(), c.ready(), c.walletAskable()]).toEqual([0, null, false, false]);
		await c.start(detail(), 'bank_transfer');
		expect(c.bankLedgers().map((l) => l.id)).toEqual(['l_bank']);
		expect(c.cashLedgers().map((l) => l.id)).toEqual(['l_cash']);
		expect(c.rowChoices()['p1']).toMatchObject({ open: true, how: 'bank_transfer' });
		expect([c.amount(), c.walletAskable(), c.ready()]).toEqual([2100, true, false]);
		c.rowChoices.update((all) => ({ ...all, p1: { ...(all['p1'] as RefundRowChoice), reference: 'UTR123456' } }));
		expect(c.ready()).toBe(true);
		// A gift card's share has no way to choose; with nothing paid there is no table at all.
		await c.start(detail({ payments: [pay('g1', 'giftCard', 300), pay('p1', 'upi', 6000)] }), 'wallet');
		expect(Object.keys(c.rowChoices())).toEqual(['p1']);
		await c.start(detail({ payments: [] }), 'wallet');
		expect([c.table(), c.rowChoices()]).toEqual([null, {}]);
		const own = popup();
		await own.c.start(detail(), 'own');
		expect(own.c.rowChoices()).toEqual({});
		// A business buyer's account holds wallet money too; a buyer with no account has none.
		await own.c.start(detail({}, { buyer: { kind: 'business', businessId: 'biz_1', name: 'Boutique' } }), 'own');
		expect(own.c.walletAskable()).toBe(true);
		await own.c.start(detail({}, { buyer: { kind: 'business', name: 'Walk-in' } }), 'own');
		expect(own.c.walletAskable()).toBe(false);
	});

	it('reads no ledgers when the books are not there', async () => {
		const { c } = popup(undefined, () => throwError(() => new Error('down')));
		await c.start(detail(), 'own');
		expect([c.bankLedgers(), c.cashLedgers()]).toEqual([[], []]);
	});

	it('starts on the way it was paid when the wallet was pressed for a buyer with no account', async () => {
		const { c } = popup();
		await c.start(detail({}, { buyer: { kind: 'person', name: 'Guest' } }), 'wallet');
		expect([c.walletAskable(), c.rowChoices(), c.ready()]).toEqual([false, {}, false]);
	});

	it('names the box, the day and the amount when the cash isn’t there', async () => {
		const short = { box: 'Behala till', day: '2026-12-22', shortINR: 300 };
		const { c } = popup(() =>
			throwError(() => ({ error: { issues: [{ code: 'cash_box_below_zero', params: short }] } })),
		);
		await c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
		await c.give();
		expect(c.error()).toBe('cash_problem_cash_box_below_zero_by(Behala till|22 Dec 2026|₹300)');
	});

	it('closes when the order can’t be read again after it changed: nothing is given back on a guess', async () => {
		const { c, http, modal } = popup(
			() => throwError(() => ({ error: { error: { issues: [{ code: 'order_changed' }] } } })),
			undefined,
			() => throwError(() => new Error('down')),
		);
		await c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
		await c.give();
		expect([http.post.mock.calls.length, modal.dismiss.mock.calls.length, c.saving()]).toEqual([1, 1, false]);
	});

	it('gives the money back, one instruction per payment', async () => {
		const { c, http, modal } = popup();
		await c.give();
		expect(http.post).not.toHaveBeenCalled();
		await c.start(detail(), 'wallet');
		await c.give();
		// The wallet waits for what the buyer asked.
		expect(http.post).not.toHaveBeenCalled();
		c.rowChoices.update((all) => ({
			...all,
			p1: { ...(all['p1'] as RefundRowChoice), askedHow: 'phone', askedWords: 'Keep it in my wallet' },
		}));
		await c.give();
		expect(http.post).toHaveBeenCalledWith(expect.stringContaining('/admin/orders/ord_1/money-left/refund'), {
			revision: 7,
			refund: {
				how: 'each',
				payments: [
					{
						paymentId: 'p1',
						way: { how: 'wallet', buyerAsked: { how: 'phone', words: 'Keep it in my wallet' } },
					},
				],
			},
		});
		expect(modal.close).toHaveBeenCalledWith(true);
		expect(c.saving()).toBe(false);
	});

	it('sends gift card or wallet money back its own way when there is no rupee row', async () => {
		const cards = popup();
		await cards.c.start(detail({ payments: [pay('g1', 'giftCard', 6300)] }), 'own');
		await cards.c.give();
		expect((cards.http.post.mock.calls[0] as unknown[] | undefined)?.[1]).toEqual({
			revision: 7,
			refund: { how: 'gift_card' },
		});
		const wallet = popup();
		await wallet.c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
		await wallet.c.give();
		expect((wallet.http.post.mock.calls[0] as unknown[] | undefined)?.[1]).toEqual({
			revision: 7,
			refund: { how: 'wallet', buyerAsked: null },
		});
	});

	it('says why the money could not go back', async () => {
		for (const [error, key] of [
			// The order changed meanwhile: it is read again, and the pop-up goes on from its new revision (OA-05).
			[{ error: { error: { issues: [{ code: 'order_changed' }] } } }, 'ships_from_changed'],
			[
				{ error: { error: { issues: [{ code: 'refund_upi_needs_bank' }] } } },
				ORDER_REFUSALS.en['rf_problem_refund_upi_needs_bank'],
			],
			[{ error: { error: { issues: [{ code: 'something_else' }] } } }, 'gb_failed'],
			[new Error('down'), 'gb_failed'],
		] as const) {
			const { c, modal } = popup(() => throwError(() => error));
			await c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
			await c.give();
			expect(c.error()).toBe(key);
			expect([c.saving(), modal.close.mock.calls.length]).toEqual([false, 0]);
			expect(c.detail()?.order.revision).toBe(key === 'ships_from_changed' ? 8 : 7);
		}
		// Nothing is held any more: the pop-up says so and closes; the page has been read again.
		const none = popup(
			() => throwError(() => ({ error: { error: { issues: [{ code: 'money_left_none' }] } } })),
			undefined,
			() => of(detail({}, { moneyLeft: null })),
		);
		await none.c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
		await none.c.give();
		expect(none.notifier.showError).toHaveBeenCalledWith('gb_none');
		expect(none.modal.dismiss).toHaveBeenCalled();
	});

	it.each([
		['en', '26 Dec 2026'],
		['bn', '26 ডিসেঃ 2026'],
	])('names the cash box that is short, the day and the amount (%s)', async (lang, day) => {
		setDateLanguage(lang);
		const { c, modal } = popup(() => throwError(() => CASH_SHORT));
		await c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
		await c.give();
		expect(c.error()).toBe(`cash_problem_cash_box_below_zero_by(Gariahat till|${day}|₹1,500)`);
		expect(modal.close).not.toHaveBeenCalled();
	});
});

describe('opening "Give back"', () => {
	it('starts the pop-up on the way and tells whether money went back', async () => {
		const start = vi.fn(() => Promise.resolve());
		const instance = { start, saving: () => sending };
		let sending = true;
		const open = vi.fn((..._args: [unknown, { beforeDismiss: () => boolean }]) => ({
			componentInstance: instance,
			result: Promise.resolve(undefined),
		}));
		expect(await openGiveBack({ open } as unknown as NgbModal, detail(), 'own')).toBe(false);
		expect(open).toHaveBeenCalledWith(OrderGiveBack, expect.objectContaining({ ariaLabelledBy: 'gb_title' }));
		// Esc and a click outside wait while the refund is on its way (OA-05).
		const beforeDismiss = open.mock.calls[0]?.[1].beforeDismiss as () => boolean;
		expect(beforeDismiss()).toBe(false);
		sending = false;
		expect(beforeDismiss()).toBe(true);
	});
});

describe('"Give back" after "changed meanwhile": what the order says when it is read again', () => {
	const refusal = (code: string) => ({ error: { error: { issues: [{ code }] } } });

	/** The pop-up on ₹2,100 held, a bank transfer typed for it, then the press the server refuses. */
	async function pressed(code: string, read: () => unknown) {
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		const notifier = { showError: vi.fn() };
		const orders = { detail: vi.fn(read) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				provideTanStackQuery(new QueryClient()),
				{ provide: HttpClient, useValue: { post: vi.fn(() => throwError(() => refusal(code))) } },
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of(chart)) } },
				{ provide: AuthStore, useValue: { permissions: signal(['order.index', 'refund.action']) } },
				{ provide: OrdersGateway, useValue: orders },
				{ provide: NotificationService, useValue: notifier },
				{ provide: TranslocoService, useValue: { translate: t } },
			],
		});
		TestBed.overrideComponent(OrderGiveBack, { set: { imports: [], template: '' } });
		const c = TestBed.createComponent(OrderGiveBack).componentInstance;
		await c.start(detail(), 'bank_transfer');
		const typed = {
			p1: { ...(c.rowChoices()['p1'] as RefundRowChoice), ledgerId: 'l_bank', reference: 'UTR123456' },
		};
		c.rowChoices.set(typed);
		await c.give();
		return { c, modal, notifier, orders, typed };
	}

	it('a read that failed is said, and the pop-up stays with what was typed', async () => {
		for (const code of ['order_changed', 'money_left_none']) {
			const { c, modal, notifier, orders, typed } = await pressed(code, () =>
				throwError(() => new Error('down')),
			);
			expect(c.error()).toBe('ord_changed_unread');
			expect([modal.dismiss.mock.calls.length, notifier.showError.mock.calls.length]).toEqual([0, 0]);
			expect(c.rowChoices()).toEqual(typed);
			expect([c.detail()?.order.revision, c.saving(), c.ready()]).toEqual([7, false, true]);
			// The connection is back: the next press reads the order and goes on from it.
			orders.detail.mockReturnValue(of(detail({}, { revision: 8 })));
			await c.give();
			expect([c.error(), c.detail()?.order.revision]).toEqual(['ships_from_changed', 8]);
		}
	});

	it('says nothing is held only when the order, read again, says so', async () => {
		for (const order of [
			{ moneyLeft: null },
			{ moneyLeft: { amountINR: 2100, since: 'x', choice: 'hold', settledAt: '2026-12-22T01:00:00.000Z' } },
			{ moneyLeft: { amountINR: 0, since: 'x', choice: 'hold', settledAt: null } },
			{ status: 'cancelled' },
		]) {
			const { c, modal, notifier } = await pressed('order_changed', () => of(detail({}, order)));
			expect(notifier.showError.mock.calls).toEqual([['gb_none']]);
			expect([modal.dismiss.mock.calls.length, c.saving(), c.error()]).toEqual([1, false, null]);
		}
	});

	it('the order read again keeps the way chosen and the reference typed: no second press by another way', async () => {
		const { c, typed } = await pressed('order_changed', () => of(detail({}, { revision: 8 })));
		expect([c.error(), c.detail()?.order.revision]).toEqual(['ships_from_changed', 8]);
		expect([c.rowChoices(), c.ready()]).toEqual([typed, true]);
	});

	it('a wallet chosen for a buyer who has no account any more starts on the card’s way again', async () => {
		const { c, orders } = await pressed('order_changed', () => throwError(() => new Error('down')));
		c.rowChoices.update((all) => ({
			p1: {
				...(all['p1'] as RefundRowChoice),
				how: 'wallet',
				askedHow: 'phone',
				askedWords: 'Asked for the wallet',
			},
		}));
		orders.detail.mockReturnValue(of(detail({}, { revision: 8, buyer: { kind: 'person', name: 'Guest' } })));
		await c.give();
		expect(c.rowChoices()['p1']).toMatchObject({ how: 'bank_transfer', reference: '' });
	});
});
