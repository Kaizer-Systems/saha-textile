import { HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';

import { TranslocoService } from '@jsverse/transloco';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { Action, Store } from '@ngrx/store';
import { combineLatest, concatMap, delay, EMPTY, filter, map, Observable, switchMap, take } from 'rxjs';
import { catchError } from 'rxjs/operators';

import { AuthStore } from '@core/state/auth.store';
import { CartService } from '@data-access/services/cart.service';
import { NotificationService } from '@data-access/services/notification.service';
import { saidRefusal } from '@shared/util/said-refusals';

import { ApiCartView, cartItem, lineChoice } from './cart-view';
import { CartActions } from './cart.actions';
import { selectCartItems, selectCartOfAccount } from './cart.selectors';

const loaded = (view: ApiCartView) => ({
	items: view.lines.map(cartItem),
	total: view.subtotalINR,
	ofAccount: view.ofAccount,
});

/** What goes to the server's cart: a read, or one of the shopper's changes. */
type CartCall = ReturnType<
	| typeof CartActions.getCartItems
	| typeof CartActions.addToCart
	| typeof CartActions.updateCart
	| typeof CartActions.editLine
	| typeof CartActions.deleteCart
>;

/**
 * Every change goes to the API and the whole priced cart comes back, so nothing here works out a
 * price or a stock limit. Every call to the server's cart, a read as much as a change, runs one at a time and in the
 * order it was asked: a change builds on the last, and each answer replaces the cart on screen, so an answer from
 * before a change must never arrive after that change's own. A read with its own turn beside the changes could: one
 * that answered late put the empty cart back over the line a shopper had just added, while the server held the line.
 */
@Injectable()
export class CartEffects {
	private actions$ = inject(Actions);
	private store = inject(Store);
	private cartService = inject(CartService);
	private notificationService = inject(NotificationService);
	private transloco = inject(TranslocoService);
	private authStore = inject(AuthStore);

	/** Says why, then leaves the cart as the server last described it. */
	private refused = (error: HttpErrorResponse): Observable<never> => {
		const general = error.status === 409 ? 'cart_stock_limit' : 'cart_update_failed';
		const said = saidRefusal(error, this.transloco) ?? { key: general, params: {} };
		this.notificationService.showError(this.transloco.translate(said.key, said.params));
		return EMPTY;
	};

	private saved(request: Observable<ApiCartView>) {
		return request.pipe(
			map((view) => CartActions.loadCartSuccess(loaded(view))),
			catchError(this.refused),
		);
	}

	/** One call to the server's cart, made when its turn comes, and the action its answer becomes. */
	private call(action: CartCall): Observable<Action> {
		switch (action.type) {
			case CartActions.getCartItems.type:
				return this.cartService.current().pipe(
					map((view) => CartActions.loadCartSuccess(loaded(view))),
					// Keep what is on screen. The next read will correct it.
					catchError(() => EMPTY),
				);
			case CartActions.addToCart.type: {
				// Nothing to add at zero; a negative quantity goes to its line instead (`lowerFromCard$`).
				const { payload } = action;
				if (payload.quantity <= 0) return EMPTY;
				return this.cartService
					.add({ productId: String(payload.product_id), quantity: payload.quantity, ...lineChoice(payload) })
					.pipe(
						map((view) => CartActions.cartLineAdded(loaded(view))),
						catchError(this.refused),
					);
			}
			case CartActions.updateCart.type: {
				// The steppers send a change of one. At zero the line goes. The line is read when the call's turn
				// comes, so a second tap counts on from the first tap's answer.
				const { payload } = action;
				return this.store.select(selectCartItems).pipe(
					take(1),
					switchMap((items) => {
						const item = items.find((row) => row.id === payload.id);
						if (!item) return EMPTY;
						const quantity = item.quantity + payload.quantity;
						return this.saved(
							quantity < 1
								? this.cartService.remove(item.id)
								: this.cartService.update(item.id, { quantity }),
						);
					}),
				);
			}
			case CartActions.editLine.type: {
				// The edit modal replaces a line's choices and sets its quantity outright.
				const { payload } = action;
				if (payload.id === null) return EMPTY;
				return this.saved(
					this.cartService.update(payload.id as string, {
						quantity: payload.quantity,
						...lineChoice(payload),
					}),
				);
			}
			case CartActions.deleteCart.type:
				return this.saved(this.cartService.remove(action.id));
		}
	}

	/** The one queue of calls to the server's cart: reads and changes, each after the one before it has answered. */
	serverCart$ = createEffect(() =>
		this.actions$.pipe(
			ofType(
				CartActions.getCartItems,
				CartActions.addToCart,
				CartActions.updateCart,
				CartActions.editLine,
				CartActions.deleteCart,
			),
			concatMap((action) => this.call(action)),
		),
	);

	/** A negative quantity is the stepper on a card, which lowers the line it belongs to. */
	lowerFromCard$ = createEffect(() =>
		this.actions$.pipe(
			ofType(CartActions.addToCart),
			filter(({ payload }) => payload.quantity < 0),
			map(({ payload }) => CartActions.updateCart({ payload })),
		),
	);

	/**
	 * A customer's bag, on screen and in the browser's copy, goes once their session is known to be over, whichever comes
	 * first: that answer, or a late one of the cart. A guest's own bag stays, and so does any bag while the API does not
	 * answer.
	 */
	leaveAccountBag$ = createEffect(() =>
		combineLatest([toObservable(this.authStore.sessionGone), this.store.select(selectCartOfAccount)]).pipe(
			filter(([gone, ofAccount]) => gone && ofAccount),
			map(() => CartActions.accountBagLeft()),
		),
	);

	// Sticky cart closes 1.5s after a line is added.
	closeStickyAfterAdd$ = createEffect(() =>
		this.actions$.pipe(
			ofType(CartActions.cartLineAdded),
			delay(1500),
			map(() => CartActions.closeStickyCart()),
		),
	);
}
