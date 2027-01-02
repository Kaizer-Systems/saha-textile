import { ActionReducer, INIT, UPDATE } from '@ngrx/store';

import { CartStateModel, cartAdapter, initialCartState } from './cart.models';

const STORAGE_KEY = 'ngrx_cart';
const canUseStorage = (): boolean => typeof localStorage !== 'undefined';

const { selectAll } = cartAdapter.getSelectors();

/**
 * Feature meta-reducer persisting the cart to localStorage (replaces the NGXS
 * storage plugin's 'cart' key). Only the items, the total and whose bag it is are persisted
 * (denormalized to a plain array so the stored shape is adapter-independent, then rehydrated via
 * adapter.setAll). The sticky/sidebar toggles are transient UI and always start
 * closed on load — what the old CartState.ngxsOnInit did. SSR-safe.
 *
 * A copied value: the server owns the bag, and each answer of its replaces the copy. A customer's copy is emptied once
 * the shop learns that their session is over (`CartEffects.leaveAccountBag$`), so nobody else finds it in this browser.
 */
export function cartPersistenceMetaReducer(reducer: ActionReducer<CartStateModel>): ActionReducer<CartStateModel> {
	return (state, action) => {
		if ((action.type === INIT || action.type === UPDATE) && canUseStorage()) {
			const saved = localStorage.getItem(STORAGE_KEY);
			if (saved) {
				try {
					const { items, total, ofAccount } = JSON.parse(saved);
					const rehydrated = {
						...cartAdapter.setAll(items ?? [], initialCartState),
						total: total ?? 0,
						ofAccount: ofAccount === true,
					};
					return reducer(rehydrated, action);
				} catch {
					// ignore corrupt storage
				}
			}
		}

		const nextState = reducer(state, action);
		if (canUseStorage() && nextState) {
			const { total, ofAccount } = nextState;
			localStorage.setItem(STORAGE_KEY, JSON.stringify({ items: selectAll(nextState), total, ofAccount }));
		}
		return nextState;
	};
}
