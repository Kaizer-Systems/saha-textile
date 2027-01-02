import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action, Store } from '@ngrx/store';
import { BehaviorSubject, firstValueFrom, Observable, of, Subject, throwError, toArray } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { CartService } from '@data-access/services/cart.service';
import { NotificationService } from '@data-access/services/notification.service';
import { noAnswer } from '@shared/util/lost-calls.testing';
import { refusedCall, spoken } from '@shared/util/shop-refusals.testing';

import { ApiCartView } from './cart-view';
import { CartActions } from './cart.actions';
import { CartEffects } from './cart.effects';
import { selectCartOfAccount } from './cart.selectors';

const view = { id: 'c1', lines: [], subtotalINR: 300, count: 1 };
const loaded = CartActions.loadCartSuccess({ items: [], total: 300 });

const setup = (items: unknown[] = [], transloco: unknown = { translate: (key: string) => key }) => {
	const actions$ = new Subject<Action>();
	/** The cart on screen: the store hands out what it holds when it is asked. */
	const held$ = new BehaviorSubject(items);
	const ofAccount$ = new BehaviorSubject(false);
	const sessionGone = signal(false);
	const answer = (): Observable<unknown> => of(view);
	const service = {
		current: vi.fn(answer),
		add: vi.fn(answer),
		update: vi.fn(answer),
		remove: vi.fn(answer),
	};
	const toasts = { showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			CartEffects,
			provideMockActions(() => actions$),
			{
				provide: Store,
				useValue: { select: (what: unknown) => (what === selectCartOfAccount ? ofAccount$ : held$) },
			},
			{ provide: AuthStore, useValue: { sessionGone } },
			{ provide: CartService, useValue: service },
			{ provide: NotificationService, useValue: toasts },
			{ provide: TranslocoService, useValue: transloco },
		],
	});
	return { actions$, held$, ofAccount$, sessionGone, service, toasts, effects: TestBed.inject(CartEffects) };
};

const run = async (source: { pipe: never } | unknown, actions$: Subject<Action>, action: Action) => {
	const seen = firstValueFrom((source as Subject<Action>).pipe(toArray()));
	actions$.next(action);
	actions$.complete();
	return seen;
};

const payload = (over: Record<string, unknown> = {}) =>
	({ id: null, product_id: 'p1', variation_id: null, quantity: 1, ...over }) as never;

afterEach(() => vi.useRealTimers());

describe('CartEffects', () => {
	it('reads the cart, and keeps the screen quietly when the read fails', async () => {
		const { effects, actions$, service, toasts } = setup();
		expect(await run(effects.serverCart$, actions$, CartActions.getCartItems())).toEqual([loaded]);
		expect(service.current).toHaveBeenCalledOnce();

		const failed = setup();
		failed.service.current.mockReturnValue(throwError(() => new Error('down')));
		expect(await run(failed.effects.serverCart$, failed.actions$, CartActions.getCartItems())).toEqual([]);
		expect(failed.toasts.showError).not.toHaveBeenCalled();
		expect(toasts.showError).not.toHaveBeenCalled();
	});

	it('says whose bag the answer is', async () => {
		const { effects, actions$, service } = setup();
		service.current.mockReturnValue(of({ ...view, ofAccount: true }));
		expect(await run(effects.serverCart$, actions$, CartActions.getCartItems())).toEqual([
			CartActions.loadCartSuccess({ items: [], total: 300, ofAccount: true }),
		]);
	});

	it('lets a customer’s bag go once their session is known to be over, also when its answer comes after that', () => {
		const { effects, ofAccount$, sessionGone } = setup();
		const seen: Action[] = [];
		effects.leaveAccountBag$.subscribe((action) => seen.push(action));
		// A guest's own bag stays, and a customer's stays while the API has not said that the session is over.
		TestBed.tick();
		sessionGone.set(true);
		TestBed.tick();
		sessionGone.set(false);
		TestBed.tick();
		ofAccount$.next(true);
		expect(seen).toEqual([]);

		sessionGone.set(true);
		TestBed.tick();
		expect(seen).toEqual([CartActions.accountBagLeft()]);
		ofAccount$.next(false);
		ofAccount$.next(true);
		expect(seen).toEqual([CartActions.accountBagLeft(), CartActions.accountBagLeft()]);
	});

	it('adds the choice and no price', async () => {
		const { effects, actions$, service } = setup();
		const add = CartActions.addToCart({ payload: payload({ unit_price: 1, quantity: 2 }) });
		expect(await run(effects.serverCart$, actions$, add)).toEqual([
			CartActions.cartLineAdded({ items: [], total: 300 }),
		]);
		expect(service.add).toHaveBeenCalledWith({ productId: 'p1', quantity: 2, variationId: null, addons: [] });
	});

	it('says when there is not enough stock, and when anything else fails', async () => {
		const stock = setup();
		stock.service.add.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409 })));
		const add = CartActions.addToCart({ payload: payload() });
		expect(await run(stock.effects.serverCart$, stock.actions$, add)).toEqual([]);
		expect(stock.toasts.showError).toHaveBeenCalledWith('cart_stock_limit');

		const down = setup();
		down.service.add.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 500 })));
		await run(down.effects.serverCart$, down.actions$, add);
		expect(down.toasts.showError).toHaveBeenCalledWith('cart_update_failed');

		const cut = setup();
		cut.service.add.mockReturnValue(throwError(() => noAnswer()));
		expect(await run(cut.effects.serverCart$, cut.actions$, add)).toEqual([]);
		expect(cut.toasts.showError).toHaveBeenCalledWith('no_answer_again');
	});

	const name = 'Jamdani';
	it.each([
		[
			'too_many_pieces',
			{ most: 99 },
			'You can have up to 99 pieces of one item in the cart. Lower the number.',
			'একটি জিনিস কার্টে সর্বোচ্চ 99টি রাখা যায়। সংখ্যা কমান।',
		],
		[
			'below_shortest_cut',
			{ cutTenths: 15 },
			'The shortest cut is 1.5 m. Choose 1.5 m or more.',
			'সবচেয়ে কম কাটা 1.5 মি.। 1.5 মি. বা তার বেশি বাছুন।',
		],
		[
			'bundle_incomplete',
			{ name },
			'Jamdani: a piece has sold out or changed. Open the set and choose again.',
			'Jamdani: একটি পিস শেষ বা বদলে গেছে। সেটটি খুলে আবার বেছে নিন।',
		],
		['bundle_not_on_sale', { name }, 'This set cannot be bought yet.', 'এই সেটটি এখনও কেনা যাচ্ছে না।'],
		[
			'unknown_variant',
			{ name },
			'Jamdani: that option isn’t on sale any more. Open the product and choose another.',
			'Jamdani: ওই বিকল্পটি আর পাওয়া যাচ্ছে না। পণ্যটি খুলে অন্য একটা বেছে নিন।',
		],
		[
			'unknown_option',
			{},
			'That option isn’t on sale any more. Open the product and choose another.',
			'ওই বিকল্পটি আর পাওয়া যাচ্ছে না। পণ্যটি খুলে অন্য একটা বেছে নিন।',
		],
		[
			'no_price',
			{ name },
			'Jamdani has no price just now, so it can’t be bought. Choose another, or ask us.',
			'Jamdani: এখন দাম দেওয়া নেই, তাই কেনা যাবে না। অন্য একটা বাছুন, বা আমাদের জিজ্ঞেস করুন।',
		],
		['size_needed', { name }, 'Jamdani: choose a size for each item.', 'Jamdani: প্রতিটি জিনিসের সাইজ বেছে নিন।'],
		['free_choice_needed', { name }, 'Jamdani: choose your free item.', 'Jamdani: আপনার ফ্রি জিনিসটি বেছে নিন।'],
		[
			'measurement_out_of_range',
			{ name },
			'Jamdani: one measurement is outside what we can stitch. Open the product and check them.',
			'Jamdani: একটি মাপ আমাদের সেলাইয়ের সীমার বাইরে। পণ্যটি খুলে মাপগুলো দেখে নিন।',
		],
		['measurements_required', { name }, 'Jamdani: fill in every measurement.', 'Jamdani: সব মাপ লিখুন।'],
		[
			'gift_card_one_per_line',
			{},
			'One line holds one gift card. Add another card instead.',
			'একটি লাইনে একটিই গিফট কার্ড থাকে। বদলে আরেকটি কার্ড যোগ করুন।',
		],
		['stock_limit', {}, 'We do not have that many in stock.', 'স্টকে এতগুলো নেই।'],
		// A refusal this shop has no words for yet keeps the general sentence, never its code.
		[
			'a_later_refusal',
			{},
			'Your cart could not be updated. Please try again.',
			'আপনার কার্ট আপডেট করা গেল না। অনুগ্রহ করে আবার চেষ্টা করুন।',
		],
	])('says why the cart was not changed (%s), in English and Bengali', async (code, params, en, bn) => {
		for (const [lang, sentence] of [
			['en', en],
			['bn', bn],
		] as const) {
			const shop = setup([], spoken(lang));
			shop.service.add.mockReturnValue(throwError(() => refusedCall(code, params)));
			await run(shop.effects.serverCart$, shop.actions$, CartActions.addToCart({ payload: payload() }));
			expect(shop.toasts.showError.mock.calls).toEqual([[sentence]]);
		}
	});

	it('sends a card stepper going down to the line, not the add route', async () => {
		const { effects, actions$, service } = setup();
		const lower = CartActions.addToCart({ payload: payload({ id: 'l1', quantity: -1 }) });
		const seen = firstValueFrom(effects.lowerFromCard$.pipe(toArray()));
		const adds = firstValueFrom(effects.serverCart$.pipe(toArray()));
		actions$.next(lower);
		actions$.next(CartActions.addToCart({ payload: payload({ quantity: 0 }) }));
		actions$.complete();
		expect(await seen).toEqual([CartActions.updateCart({ payload: payload({ id: 'l1', quantity: -1 }) })]);
		expect(await adds).toEqual([]);
		expect(service.add).not.toHaveBeenCalled();
	});

	it('closes the sticky cart after a moment', async () => {
		vi.useFakeTimers();
		const { effects, actions$ } = setup();
		const seen = firstValueFrom(effects.closeStickyAfterAdd$);
		actions$.next(CartActions.cartLineAdded({ items: [], total: 0 }));
		await vi.advanceTimersByTimeAsync(1500);
		expect(await seen).toEqual(CartActions.closeStickyCart());
	});

	it('sets the new quantity, removes at zero, and ignores an unknown line', async () => {
		const items = [{ id: 'l1', quantity: 2 }];
		const up = setup(items);
		const change = (quantity: number, id = 'l1') => CartActions.updateCart({ payload: payload({ id, quantity }) });
		expect(await run(up.effects.serverCart$, up.actions$, change(1))).toEqual([loaded]);
		expect(up.service.update).toHaveBeenCalledWith('l1', { quantity: 3 });

		const down = setup(items);
		await run(down.effects.serverCart$, down.actions$, change(-2));
		expect(down.service.remove).toHaveBeenCalledWith('l1');

		const none = setup(items);
		expect(await run(none.effects.serverCart$, none.actions$, change(1, 'nope'))).toEqual([]);
		expect(none.service.update).not.toHaveBeenCalled();
	});

	it('replaces the choices on an edit, and needs a line to edit', async () => {
		const { effects, actions$, service } = setup();
		const edit = CartActions.editLine({ payload: payload({ id: 'l1', quantity: 3, variation_id: 'v2' }) });
		expect(await run(effects.serverCart$, actions$, edit)).toEqual([loaded]);
		expect(service.update).toHaveBeenCalledWith('l1', { quantity: 3, variationId: 'v2', addons: [] });

		const none = setup();
		await run(none.effects.serverCart$, none.actions$, CartActions.editLine({ payload: payload() }));
		expect(none.service.update).not.toHaveBeenCalled();
	});

	it('removes a line, and keeps going after a refusal', async () => {
		const { effects, actions$, service, toasts } = setup();
		service.remove.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 404 })));
		const seen = firstValueFrom(effects.serverCart$.pipe(toArray()));
		actions$.next(CartActions.deleteCart({ id: 'l1' }));
		actions$.next(CartActions.deleteCart({ id: 'l2' }));
		actions$.complete();
		expect(await seen).toEqual([loaded]);
		expect(toasts.showError).toHaveBeenCalledOnce();
	});

	it('sends an add only after the read before it has answered, so the older cart never lands last', async () => {
		const { effects, actions$, service } = setup();
		const read = new Subject<ApiCartView>();
		service.current.mockReturnValue(read);
		const seen: Action[] = [];
		effects.serverCart$.subscribe((action) => seen.push(action));

		actions$.next(CartActions.getCartItems());
		actions$.next(CartActions.addToCart({ payload: payload() }));
		// The read has not answered: the add waits for its turn, whatever the read will say.
		expect(service.add).not.toHaveBeenCalled();
		read.next({ id: null, lines: [], subtotalINR: 0, count: 0 } as never);
		read.complete();

		expect(service.add).toHaveBeenCalledOnce();
		expect(seen).toEqual([
			CartActions.loadCartSuccess({ items: [], total: 0 }),
			CartActions.cartLineAdded({ items: [], total: 300 }),
		]);
	});

	it('counts a second stepper tap on from the first tap’s answer', () => {
		const { effects, actions$, service, held$ } = setup([{ id: 'l1', quantity: 2 }]);
		const first = new Subject<ApiCartView>();
		service.update.mockReturnValueOnce(first);
		effects.serverCart$.subscribe();
		const tap = CartActions.updateCart({ payload: payload({ id: 'l1', quantity: 1 }) });

		actions$.next(tap);
		actions$.next(tap);
		expect(service.update.mock.calls).toEqual([['l1', { quantity: 3 }]]);
		// The first answer reaches the cart on screen; only then is the second tap worked out and sent.
		held$.next([{ id: 'l1', quantity: 3 }]);
		first.next(view as never);
		first.complete();

		expect(service.update.mock.calls).toEqual([
			['l1', { quantity: 3 }],
			['l1', { quantity: 4 }],
		]);
	});
});
