import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AdminAuthGateway } from '@core/auth/auth-gateway';
import {
	injectProductTagListQuery,
	injectProductTagOptionsQuery,
	injectProductTagQuery,
} from '@data-access/queries/product-tag.queries';
import { ProductTagService } from '@data-access/services/product-tag.service';

import { choiceFromWay } from './accounts/refund-choice';
import { OrderDraftStore } from './orders/order-draft.store';
import { orderRefusal } from './orders/order-refusal';
import { roundOffWords } from './orders/round-off';
import { mayChangeFeatures } from './orders/tax-invoices-off';
import { billSeenKey } from './purchasing/bill-seen';
import { AuthStore } from './state/auth.store';
import { transferProblem, transferProblemKey } from './transfers/transfers.gateway';

/** Small answers of the admin's core that several pages lean on. */

const refused = (message: string, params?: object) => ({
	error: { error: { message, ...(params ? { issues: [{ code: message, params }] } : {}) } },
});

afterEach(() => sessionStorage.clear());

describe('a refund that did not finish', () => {
	it('opens at the way it was asked for, with what the buyer said when it was to the wallet', () => {
		const asked = { how: 'phone', words: 'Please keep it for my next saree' };
		expect(choiceFromWay('gateway', { how: 'wallet', buyerAsked: asked } as never)).toMatchObject({
			open: true,
			how: 'wallet',
			askedHow: 'phone',
			askedWords: 'Please keep it for my next saree',
		});
		// Money that was the wallet's own share goes back there with nothing asked.
		expect(choiceFromWay('wallet' as never, { how: 'wallet' } as never)).toMatchObject({
			open: false,
			askedHow: '',
			askedWords: '',
		});
	});
});

describe('asking for a new password', () => {
	it('says no email can go when the server says so, and else that it did not work', async () => {
		const requestPasswordReset = vi.fn(() => throwError(() => refused('email_not_sent')));
		TestBed.configureTestingModule({
			providers: [
				{ provide: AdminAuthGateway, useValue: { requestPasswordReset } },
				{ provide: Router, useValue: { navigate: vi.fn() } },
			],
		});
		const store = TestBed.inject(AuthStore);
		await expect(store.requestPasswordReset('someone@example.test')).resolves.toBe(false);
		expect([store.error(), store.pending()]).toEqual(['email_not_sent', false]);
		requestPasswordReset.mockReturnValue(throwError(() => new Error('down')));
		await store.requestPasswordReset('someone@example.test');
		expect(store.error()).not.toBe('email_not_sent');
		expect(store.error()).toBeTruthy();
	});
});

describe('the order being put together', () => {
	const line = (productId: string, quantity: number) =>
		({ productId, variationId: null, quantity, soldBy: 'piece' }) as never;
	const buyer = { kind: 'person', customer: { id: 'cus_1' } } as never;

	it('changes one line by a step, and drops it at nothing', () => {
		const store = TestBed.inject(OrderDraftStore);
		store.clear();
		store.add(line('p1', 2));
		store.add(line('p2', 1));
		const key = store.lines()[0]!.key;
		store.change(key, 1);
		expect(store.lines().map((row) => row.quantity)).toEqual([3, 1]);
		store.change(key, -3);
		expect(store.lines().map((row) => row.productId)).toEqual(['p2']);
	});

	it('starts empty for pieces added to an open order, and keeps its cart when held money is let go', () => {
		const store = TestBed.inject(OrderDraftStore);
		store.add(line('p1', 2));
		const addingTo = { orderId: 'ord_1', orderNumber: 'ST-2611-000001', buyerName: 'Test Person' };
		store.startAddingTo(addingTo, buyer);
		expect([store.lines(), store.addingTo(), store.currency()]).toEqual([[], addingTo, 'INR']);
		store.startUsingHeld({ orderId: 'ord_2', orderNumber: 'ST-2611-000002' }, buyer);
		store.add(line('p1', 2));
		store.dropHeld();
		expect([store.heldFrom(), store.lines().length, store.buyer()]).toEqual([null, 1, buyer]);
		store.dropHeld();
		expect(store.heldFrom()).toBeNull();
		store.clear();
	});
});

describe('a refused order call', () => {
	it('keeps its code and its plain values, and nothing that is neither', () => {
		expect(orderRefusal(refused('order_changed', { sku: 'S-1', left: 2, nested: {} }))).toEqual({
			code: 'order_changed',
			params: { sku: 'S-1', left: 2 },
		});
		expect(orderRefusal(refused('order_changed'))).toEqual({ code: 'order_changed', params: {} });
		expect(orderRefusal({ error: { message: 'plain' } })).toEqual({ code: 'plain', params: {} });
		expect(orderRefusal({ error: { error: { issues: ['x'] } } })).toEqual({ code: '', params: {} });
		expect([orderRefusal(null), orderRefusal({ error: 'text' })]).toEqual([
			{ code: '', params: {} },
			{ code: '', params: {} },
		]);
	});
});

describe('words and rights the order pages share', () => {
	it('writes a round off with its sign', () => {
		expect([roundOffWords(-0.25), roundOffWords(0.1)]).toEqual(['− ₹0.25', '+₹0.10']);
	});

	it('sends to Features only someone who may read the settings and change the company', () => {
		expect([
			mayChangeFeatures(['setting.index', 'company.edit']),
			mayChangeFeatures(['setting.index']),
			mayChangeFeatures(['company.edit']),
		]).toEqual([true, false, false]);
	});
});

describe('a supplier paper already in the books', () => {
	it('names what holds it, a draft as a draft, and the number even when it has a colon', () => {
		expect(billSeenKey('bill_seen_before:paper:purchaseEntry:PE/1')).toEqual({
			key: 'bill_seen_paper_purchaseEntry',
			params: { number: 'PE/1' },
		});
		expect(billSeenKey('bill_seen_before:photo:claim:draft:A:1')).toEqual({
			key: 'bill_seen_photo_claim_draft',
			params: { number: 'A:1' },
		});
		expect(billSeenKey('bill_seen_before:paper:claim:')?.params).toEqual({ number: '' });
		expect(billSeenKey('bill_seen_meanwhile')).toEqual({ key: 'bill_seen_meanwhile', params: {} });
		expect(billSeenKey('something_else')).toBeNull();
	});
});

describe('a refused transfer', () => {
	const t = { translate: (key: string) => key } as never;

	it('says why an undo is held in the words every undo uses', () => {
		expect(transferProblemKey('undo_bank_matched')).toEqual({ key: 'undo_problem_undo_bank_matched', params: {} });
	});

	it('names how many are free where the server counted them', () => {
		expect(transferProblem(refused('transfer_not_enough_stock:SKU-1', { freeQty: 2 }), t)).toEqual({
			key: 'tr_problem_transfer_not_enough_here',
			params: { free: '2', sku: 'SKU-1' },
		});
	});

	it('gives the books’ own refusals in the books’ words, and an unknown one its code', () => {
		expect(transferProblem(refused('cash_receipt_over_limit', { limitINR: 1000 }), t).key).toBe(
			'books_cash_over_limit',
		);
		expect(transferProblem(refused('never_heard_of'), t)).toEqual({
			key: 'cash_failed',
			params: { code: 'never_heard_of' },
		});
	});
});

describe('product tags read by the pages', () => {
	it('are a page of the list, every name, and one tag only once it is chosen', async () => {
		const tags = {
			list: vi.fn(() => of({ rows: ['a'] })),
			options: vi.fn(() => of([{ id: 'tag_1' }])),
			get: vi.fn((id: string) => of({ id })),
		};
		TestBed.configureTestingModule({
			providers: [provideTanStackQuery(new QueryClient()), { provide: ProductTagService, useValue: tags }],
		});
		const read = async (make: () => { data: () => unknown }) => {
			const query = TestBed.runInInjectionContext(make);
			for (let i = 0; i < 40 && query.data() === undefined; i += 1) {
				TestBed.tick();
				await new Promise((done) => setTimeout(done, 5));
			}
			return query.data();
		};
		expect(await read(() => injectProductTagListQuery(() => ({ q: 'silk' }) as never))).toEqual({ rows: ['a'] });
		expect(tags.list).toHaveBeenCalledWith({ q: 'silk' });
		expect(await read(() => injectProductTagOptionsQuery())).toEqual([{ id: 'tag_1' }]);
		expect(await read(() => injectProductTagQuery(() => 'tag_1'))).toEqual({ id: 'tag_1' });
		await read(() => injectProductTagQuery(() => null));
		expect(tags.get).toHaveBeenCalledTimes(1);
	});
});
