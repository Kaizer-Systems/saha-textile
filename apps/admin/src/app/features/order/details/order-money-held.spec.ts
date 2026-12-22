import { HttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { AuthStore } from '@core/state/auth.store';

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
	function card(permissions: string[] = ['order.edit', 'refund.action'], query: Record<string, string> = {}) {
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
		expect([c.name(), c.first(), c.via(), c.canGiveBack()]).toEqual(['Ananya Sen', 'Ananya', 'ord_via_upi', true]);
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

	it('names the buyer from the delivery address and the way they paid', () => {
		const { fixture, c } = card(['order.edit']);
		expect(c.canGiveBack()).toBe(false);
		const ways: [unknown[], string][] = [
			[[pay('p1', 'gateway', 6300, { gateway: { id: 'paypal' } })], 'ord_via_paypal'],
			[[pay('p1', 'gateway', 6300, { gateway: { id: 'ccavenue' } })], 'ord_via_inr_gateway'],
			[[pay('p1', 'upi', 100, { state: 'pending' })], 'mi_how_they_paid'],
			[[], 'mi_how_they_paid'],
		];
		for (const [payments, via] of ways) {
			fixture.componentRef.setInput('detail', detail({ payments }, { buyer: null }));
			expect([c.name(), c.via()]).toEqual(['Delivery Name', via]);
		}
		fixture.componentRef.setInput('detail', detail({}, { buyer: null, addresses: {} }));
		expect([c.name(), c.first()]).toEqual(['', '']);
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
		expect(changed).toHaveBeenCalledTimes(1);
		// Closed without giving anything back.
		open.mockReturnValueOnce({ componentInstance: { start }, result: Promise.reject(new Error('dismissed')) });
		await c.giveBack('own');
		expect(changed).toHaveBeenCalledTimes(1);
	});

	it('"Use it for another item" opens Create order with the held money (picture 4)', () => {
		const { fixture, c, navigate } = card();
		fixture.componentRef.setInput('detail', detail());
		c.useForAnother();
		expect(navigate).toHaveBeenCalledWith(['/order/create'], { queryParams: { heldFrom: 'ord_1' } });
	});

	it('offers "Use it for another item" only to those who may also make orders (round 4, Q1)', () => {
		expect(card().c.canUseForAnother()).toBe(false);
		expect(card(['order.edit', 'refund.action', 'order.create']).c.canUseForAnother()).toBe(true);
		expect(card(['order.create']).c.canUseForAnother()).toBe(false);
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
	function popup(post: () => unknown = () => of({}), chartOf: () => unknown = () => of(chart)) {
		const http = { post: vi.fn(post) };
		const modal = { close: vi.fn(), dismiss: vi.fn() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: HttpClient, useValue: http },
				{ provide: NgbActiveModal, useValue: modal },
				{ provide: LedgerGateway, useValue: { chart: vi.fn(chartOf) } },
				{ provide: TranslocoService, useValue: { translate: t } },
			],
		});
		TestBed.overrideComponent(OrderGiveBack, { set: { imports: [], template: '' } });
		const c = TestBed.createComponent(OrderGiveBack).componentInstance;
		return { c, http, modal };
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
			[{ error: { error: { issues: [{ code: 'money_left_none' }] } } }, 'gb_none'],
			[{ error: { error: { issues: [{ code: 'order_changed' }] } } }, 'ships_from_changed'],
			[
				{ error: { error: { issues: [{ code: 'refund_way_not_allowed' }] } } },
				'rf_problem_refund_way_not_allowed',
			],
			[{ error: { error: { issues: [{ code: 'something_else' }] } } }, 'gb_failed'],
			[new Error('down'), 'gb_failed'],
		] as const) {
			const { c, modal } = popup(() => throwError(() => error));
			await c.start(detail({ payments: [pay('w1', 'wallet', 6300)] }), 'own');
			await c.give();
			expect(c.error()).toBe(key);
			expect([c.saving(), modal.close.mock.calls.length]).toEqual([false, 0]);
		}
	});
});

describe('opening "Give back"', () => {
	it('starts the pop-up on the way and tells whether money went back', async () => {
		const start = vi.fn(() => Promise.resolve());
		const open = vi.fn(() => ({ componentInstance: { start }, result: Promise.resolve(undefined) }));
		expect(await openGiveBack({ open } as unknown as NgbModal, detail(), 'own')).toBe(false);
		expect(open).toHaveBeenCalledWith(OrderGiveBack, expect.objectContaining({ ariaLabelledBy: 'gb_title' }));
	});
});
