import type {
	AdminGiftCardFilter,
	GiftCard,
	GiftCardDesign,
	GiftCardEntry,
	GiftCardLot,
	GiftCardOccasion,
	GiftCardSettings,
} from '@saha-textile/contracts';

import type { TransactionContext } from './transaction-manager.port';

/** A card's code as kept: its keyed hash (for adding) and a sealed copy (for Resend and the composed card). */
export interface GiftCardSecret {
	codeHash: string;
	codeSealed: string;
}

export interface GiftCardListQuery {
	filter: AdminGiftCardFilter;
	search: string;
	/** Today, and the last day that still counts as "expiring soon" (today + 30). */
	today: string;
	soonUntil: string;
	page: number;
	pageSize: number;
}

/**
 * MC-11 (owner, 12 Dec 2026): a bought gift card is made once per order line. A second sold card for the same order and
 * line is refused with this, by the store's unique key, so the issuer reads the card already made instead of making
 * two codes and booking the money twice.
 */
export class GiftCardLineIssuedError extends Error {
	constructor(
		readonly orderId: string,
		readonly lineId: string,
	) {
		super(`Order ${orderId} line ${lineId} already has its gift card`);
		this.name = 'GiftCardLineIssuedError';
	}
}

/** Sums for the admin's tiles, from the statement entries since each instant. */
export interface GiftCardTileSums {
	lapsedPaise: number;
	soldPaise: number;
	soldCards: number;
	promotionalCards: number;
}

/**
 * Gift cards, their dated lots and their statement (brief "Gift cards", 7 Dec 2026). A lot's money only moves by the
 * conditional steps below, inside the transaction of the document that causes it, so two orders can never spend the same
 * rupee. Money is kept in paise inside the store.
 */
export interface GiftCardRepository {
	/**
	 * Saves a new card. A sold card is one per bought order line: one for an order line that already has a live sold
	 * card (neither blocked nor refunded) is refused with `GiftCardLineIssuedError`.
	 */
	insertCard(card: GiftCard, secret: GiftCardSecret, context?: TransactionContext): Promise<GiftCard>;
	getCard(id: string, context?: TransactionContext): Promise<GiftCard | null>;
	findByCodeHash(hash: string, context?: TransactionContext): Promise<GiftCard | null>;
	/**
	 * Writes the whole card, so only inside the transaction that read it: from an older copy it would take back what
	 * someone else wrote meanwhile. A step that changes a few fields has a write of its own below.
	 */
	saveCard(card: GiftCard, context?: TransactionContext): Promise<GiftCard>;
	/** Stops a card, while it is neither stopped nor refunded; null when it is already. Nothing else is written. */
	stopCard(
		id: string,
		blocked: NonNullable<GiftCard['blocked']>,
		context?: TransactionContext,
	): Promise<GiftCard | null>;
	/** The moment a card first went out, kept once. Nothing else is written. */
	markCardSent(id: string, at: string, context?: TransactionContext): Promise<void>;
	/** Marks a card's sale undone, while nobody has added it and it isn't refunded; false when either is so. */
	markCardRefunded(id: string, at: string, context?: TransactionContext): Promise<boolean>;
	/** The chip and the soonest open day, worked out from the card and its lots in the same transaction. */
	saveCardState(
		id: string,
		state: Pick<GiftCard, 'status' | 'nextExpiresOn' | 'updatedAt'>,
		context: TransactionContext,
	): Promise<GiftCard>;
	/** The sealed code, for Resend and the composed card; never listed or logged. */
	sealedCode(id: string): Promise<string | null>;
	listCards(query: GiftCardListQuery): Promise<{ items: GiftCard[]; total: number }>;
	countCards(query: Pick<GiftCardListQuery, 'today' | 'soonUntil'>): Promise<Record<AdminGiftCardFilter, number>>;
	cardsForOrder(orderId: string, context?: TransactionContext): Promise<GiftCard[]>;
	cardsHeldBy(customerId: string, context?: TransactionContext): Promise<GiftCard[]>;
	/**
	 * Sold cards to send now: set for a moment at or before `now`, or sent now and not yet gone (the fallback round). Only
	 * cards with a recipient email: the card always goes by email (its SMS, to a mobile in any country, goes beside it), so
	 * a card without one is never due.
	 */
	dueToSend(now: string, limit: number): Promise<GiftCard[]>;
	/** Cards whose soonest open lot ended before `today` and whose chip still says it is open. */
	staleStatuses(today: string, limit: number): Promise<GiftCard[]>;

	insertLot(lot: GiftCardLot, context?: TransactionContext): Promise<GiftCardLot>;
	getLot(id: string, context?: TransactionContext): Promise<GiftCardLot | null>;
	lotsOfCard(cardId: string, context?: TransactionContext): Promise<GiftCardLot[]>;
	lotsOfCustomer(customerId: string, context?: TransactionContext): Promise<GiftCardLot[]>;
	/** Takes `paise` off a lot only when it holds that much; false when it doesn't (spent meanwhile). */
	takeFromLot(lotId: string, paise: number, context?: TransactionContext): Promise<boolean>;
	/** Gives `paise` back to a lot (an order never paid). */
	giveToLot(lotId: string, paise: number, context?: TransactionContext): Promise<void>;
	/** A card added to an account: its lots become the account's. */
	assignLots(cardId: string, customerId: string, context?: TransactionContext): Promise<void>;
	/** Empties a lot into income on its last day and says how many paise it held (0 when already empty). */
	lapseLot(lotId: string, day: string, context?: TransactionContext): Promise<number>;
	/** A reminder went: kept once, and an earlier try that could not go is cleared. */
	markReminded(lotId: string, days: number): Promise<void>;
	/** A reminder could not go today, and why: it is not tried again before the next day. */
	holdReminder(lotId: string, held: NonNullable<GiftCardLot['reminderHeld']>): Promise<void>;
	/** Lots whose last day is before `today` with money left. */
	lapseDue(today: string, limit: number): Promise<GiftCardLot[]>;
	/**
	 * The lots one reminder is for (`reminderRounds`): on an account, money left, not reminded yet and not tried today,
	 * soonest end first, a page at a time from `after`.
	 */
	remindable(
		round: { days: number; from: string; to: string },
		today: string,
		limit: number,
		after: Pick<GiftCardLot, 'id' | 'expiresOn'> | null,
	): Promise<GiftCardLot[]>;

	findEntryByKey(key: string, context?: TransactionContext): Promise<GiftCardEntry | null>;
	insertEntry(entry: GiftCardEntry, context?: TransactionContext): Promise<GiftCardEntry>;
	entriesOfCard(cardId: string): Promise<GiftCardEntry[]>;
	/** An order's moves (its spends and the refunds it gave back), oldest first. */
	entriesOfOrder(orderId: string): Promise<GiftCardEntry[]>;
	/** An account's statement, newest first, optionally one card's only. */
	entriesOfCustomer(
		customerId: string,
		query: { cardId?: string; page: number; pageSize: number },
	): Promise<{ items: GiftCardEntry[]; total: number }>;
	/** Money owed on cards just before an instant: every non-promotional move up to then. */
	outstandingPaiseBefore(instant: string): Promise<number>;
	tileSums(since: { lapsed: string; sold: string }): Promise<GiftCardTileSums>;
	/** How many cards were sold per occasion, by its id. */
	soldByOccasion(): Promise<Record<string, number>>;
	/** Money owed on lots (not promotional) whose last day falls between the two days, and on how many cards. */
	expiringBetween(fromDay: string, toDay: string): Promise<{ paise: number; cards: number }>;

	/** Wrong codes tried by an account since an instant (adding is paused after 5 in an hour). */
	wrongCodesSince(customerId: string, since: string): Promise<string[]>;
	addWrongCode(customerId: string, at: string): Promise<void>;
}

/**
 * The gift card product's two levels (owner, 7 Dec 2026): occasions, and the designs under each (its variations); and
 * Settings › Gift cards.
 */
export interface GiftCardDesignRepository {
	listOccasions(context?: TransactionContext): Promise<GiftCardOccasion[]>;
	getOccasion(id: string, context?: TransactionContext): Promise<GiftCardOccasion | null>;
	insertOccasion(occasion: GiftCardOccasion, context?: TransactionContext): Promise<GiftCardOccasion>;
	saveOccasion(occasion: GiftCardOccasion, context?: TransactionContext): Promise<GiftCardOccasion>;
	/** Sets each occasion's position to its place in `ids`. */
	reorderOccasions(ids: readonly string[], context?: TransactionContext): Promise<void>;
	/** Every design, or one occasion's, in order. */
	list(occasionId?: string, context?: TransactionContext): Promise<GiftCardDesign[]>;
	get(id: string, context?: TransactionContext): Promise<GiftCardDesign | null>;
	insert(design: GiftCardDesign, context?: TransactionContext): Promise<GiftCardDesign>;
	save(design: GiftCardDesign, context?: TransactionContext): Promise<GiftCardDesign>;
	/** Whether a design names this stored file, in its picture of now or in an earlier one. */
	namesFile(key: string): Promise<boolean>;
	/** Sets each design's position to its place in `ids`. */
	reorder(ids: readonly string[], context?: TransactionContext): Promise<void>;
	settings(context?: TransactionContext): Promise<GiftCardSettings | null>;
	saveSettings(settings: GiftCardSettings, context?: TransactionContext): Promise<GiftCardSettings>;
}
