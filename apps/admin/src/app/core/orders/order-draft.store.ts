import { computed } from '@angular/core';

import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from '@ngrx/signals';

import type {
	AdminCartWrite,
	BundleChoice,
	BusinessBuyerOption,
	CustomerBuyerOption,
	FreePick,
} from '@saha-textile/contracts';

/** Who the order is for (oc01, oc03): a shop customer or a business, as the picker found them. */
export type DraftBuyer =
	{ kind: 'person'; customer: CustomerBuyerOption } | { kind: 'business'; business: BusinessBuyerOption };

/** One cart line before the server prices it; fabric by the metre counts tenths of a metre. */
export interface DraftLine {
	key: string;
	productId: string;
	variationId: string | null;
	quantity: number;
	soldBy: 'piece' | 'metre';
	/** A set's choices from the Configure pop-up (bundle builder brief E09). */
	bundle?: BundleChoice;
	/** A product's own free items picked. */
	free?: FreePick[];
}

/** oo02 "Add pieces": the open order the cart is being added to, instead of a new order. */
export interface DraftAddingTo {
	orderId: string;
	orderNumber: string;
	buyerName: string;
}

/**
 * Order to Invoice brief, picture 4 ("Use it for another item"): the order whose held money this new order uses first.
 * Kept as read when the draft started (its number of the day); checkout asks the server for what is still held.
 */
export interface DraftHeldFrom {
	orderId: string;
	orderNumber: string;
}

interface OrderDraftState {
	buyerKind: 'person' | 'business';
	buyer: DraftBuyer | null;
	currency: string;
	lines: DraftLine[];
	addingTo: DraftAddingTo | null;
	heldFrom: DraftHeldFrom | null;
}

const STORAGE_KEY = 'st_admin_order_draft';
const EMPTY: OrderDraftState = {
	buyerKind: 'person',
	buyer: null,
	currency: 'INR',
	lines: [],
	addingTo: null,
	heldFrom: null,
};

const keyOf = (productId: string, variationId: string | null, choice?: Pick<DraftLine, 'bundle' | 'free'>): string =>
	// Two sets with different picks are two lines, as in the shop cart.
	choice?.bundle || choice?.free?.length
		? `${productId}:${variationId ?? '-'}:${JSON.stringify({ b: choice.bundle ?? null, f: choice.free ?? [] })}`
		: `${productId}:${variationId ?? '-'}`;

/** The draft lives for this browser tab, so going to checkout and back (or a reload) keeps it. */
function load(): OrderDraftState {
	try {
		const raw = sessionStorage.getItem(STORAGE_KEY);
		if (!raw) return EMPTY;
		const parsed = JSON.parse(raw) as Partial<OrderDraftState>;
		return {
			buyerKind: parsed.buyerKind === 'business' ? 'business' : 'person',
			buyer: parsed.buyer ?? null,
			currency: typeof parsed.currency === 'string' ? parsed.currency : 'INR',
			lines: Array.isArray(parsed.lines) ? parsed.lines : [],
			addingTo: parsed.addingTo ?? null,
			heldFrom: parsed.heldFrom ?? null,
		};
	} catch {
		return EMPTY;
	}
}

function save(state: OrderDraftState): void {
	try {
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch {
		// Private windows and blocked storage: the draft simply isn't kept across reloads.
	}
}

/**
 * The order being put together on Create order and Checkout (brief oc01–oc03, ck01–ck08): the buyer,
 * the currency and the lines. Prices are never kept here; the server prices the cart every time.
 */
export const OrderDraftStore = signalStore(
	{ providedIn: 'root' },
	withState<OrderDraftState>(EMPTY),
	withComputed((store) => ({
		businessId: computed(() => {
			const buyer = store.buyer();
			return buyer?.kind === 'business' ? buyer.business.id : null;
		}),
		/** What the server prices: the same body for the cart, the cards and the checkout. */
		cartWrite: computed<AdminCartWrite>(() => {
			const buyer = store.buyer();
			return {
				buyer: !buyer
					? null
					: buyer.kind === 'person'
						? { kind: 'person', customerId: buyer.customer.id }
						: { kind: 'business', businessId: buyer.business.id },
				currency: store.currency(),
				lines: store.lines().map((line) => ({
					productId: line.productId,
					variationId: line.variationId,
					quantity: line.quantity,
					addons: [],
					...(line.bundle ? { bundle: line.bundle } : {}),
					...(line.free?.length ? { free: line.free } : {}),
				})),
			};
		}),
		count: computed(() => store.lines().length),
	})),
	withMethods((store) => {
		const commit = (patch: Partial<OrderDraftState>) => {
			patchState(store, patch);
			save({
				buyerKind: store.buyerKind(),
				buyer: store.buyer(),
				currency: store.currency(),
				lines: store.lines(),
				addingTo: store.addingTo(),
				heldFrom: store.heldFrom(),
			});
		};
		return {
			// Picture 4: held money is the first buyer's and in rupees, so another buyer or currency lets it go.
			setBuyerKind(kind: 'person' | 'business'): void {
				if (store.buyerKind() === kind) return;
				commit({ buyerKind: kind, buyer: null, heldFrom: null });
			},
			setBuyer(buyer: DraftBuyer | null): void {
				commit({ buyer, buyerKind: buyer?.kind ?? store.buyerKind(), heldFrom: null });
			},
			setCurrency(currency: string): void {
				commit({ currency, ...(currency === 'INR' ? {} : { heldFrom: null }) });
			},
			/** Adds pieces (or tenths of a metre); the same piece again adds to its line. */
			add(line: Omit<DraftLine, 'key'>): void {
				const key = keyOf(line.productId, line.variationId, line);
				const existing = store.lines().find((row) => row.key === key);
				commit({
					lines: existing
						? store
								.lines()
								.map((row) =>
									row.key === key ? { ...row, quantity: row.quantity + line.quantity } : row,
								)
						: [...store.lines(), { ...line, key }],
				});
			},
			/** Changes a line by `step`; at zero the line goes. */
			change(key: string, step: number): void {
				commit({
					lines: store
						.lines()
						.map((row) => (row.key === key ? { ...row, quantity: row.quantity + step } : row))
						.filter((row) => row.quantity > 0),
				});
			},
			remove(key: string): void {
				commit({ lines: store.lines().filter((row) => row.key !== key) });
			},
			clear(): void {
				commit({ ...EMPTY });
			},
			/** Starts adding pieces to an open order (oo02): its buyer, in ₹, with an empty cart. */
			startAddingTo(addingTo: DraftAddingTo, buyer: DraftBuyer): void {
				commit({ ...EMPTY, buyer, buyerKind: buyer.kind, currency: 'INR', addingTo });
			},
			/** Picture 4: a new order for the buyer whose money is held on another order, in ₹, with an empty cart. */
			startUsingHeld(heldFrom: DraftHeldFrom, buyer: DraftBuyer): void {
				commit({ ...EMPTY, buyer, buyerKind: buyer.kind, currency: 'INR', heldFrom });
			},
			/**
			 * OA-09: the order goes on without the held money: staff let go of it at the checkout, or the server said
			 * none is held on that order any more. The buyer and the cart stay.
			 */
			dropHeld(): void {
				if (store.heldFrom()) commit({ heldFrom: null });
			},
		};
	}),
	withHooks({
		onInit(store) {
			patchState(store, load());
		},
	}),
);

export const draftLineKey = keyOf;
