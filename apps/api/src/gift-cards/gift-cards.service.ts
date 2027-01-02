import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	HttpException,
	HttpStatus,
	Inject,
	Injectable,
	Logger,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type AdminGiftCardDetail,
	type AdminGiftCardList,
	type AdminGiftCardListQuery,
	type CheckoutGiftCards,
	GIFT_CARD_ADDING_PAUSE_MINUTES,
	GIFT_CARD_WRONG_CODES_ALLOWED,
	GIFT_CARD_WRONG_CODES_WINDOW_MINUTES,
	type GiftCard,
	type GiftCardAdded,
	type GiftCardArtSize,
	type GiftCardDraw,
	type GiftCardEntry,
	type GiftCardEntryKind,
	type GiftCardLot,
	type GiftCardPromoBack,
	type GiftCardRefundLot,
	type GiftCardStatement,
	type GiftCardStatementQuery,
	type Order,
	type OrderGiftCard,
	type OrderPayment,
	PURCHASED_ORDER_STATUSES,
	type PromotionalGiftCardIssued,
	type PromotionalGiftCardWrite,
	type ShopGiftCardLink,
	type ShopGiftCards,
} from '@saha-textile/contracts';
import {
	financialYearOfDay,
	GiftCardLineIssuedError,
	GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
	addingPausedUntil,
	buyerRefundAllowed,
	giftCardOrderEnd,
	giftCardUndoneOnCancel,
	cardExpiresOn,
	cardStatus,
	drawLots,
	drawOrder,
	drawsToReturn,
	giftCardPayment,
	istDay,
	lotsWithReturned,
	normalizeCode,
	paymentDraws,
	promoBackShares,
	refundBacks,
	refundPreviewLots,
	reminderDays,
	rolesOf,
	reminderDue,
	reminderRounds,
	soldCardExpiry,
	spendable,
	spendableINR,
	EVERY_PLACE,
	lastMomentOf,
	type AdminOrderRepository,
	type CompanyRepository,
	type CustomerRepository,
	type GeneralLedgerRepository,
	type GiftCardRepository,
	type GiftCardSendQueuePort,
	type LotDraw,
	type OrderPaymentRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type WaitingMessage,
	addDays,
	daysBetween,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { yearStartMonthOf } from '../common/company-year';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import {
	ADMIN_ORDER_REPOSITORY,
	COMPANY_REPOSITORY,
	CUSTOMER_REPOSITORY,
	GENERAL_LEDGER_REPOSITORY,
	GIFT_CARD_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { BooksPostingService } from '../ledger/books-posting';
import { EditLogService } from '../ledger/edit-log';
import { LedgerService } from '../ledger/ledger.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { GiftCardCatalogueService } from './gift-card-catalogue.service';
import { GIFT_CARD_CODES, GIFT_CARD_SEND_QUEUE } from './gift-card-tokens';
import type { GiftCardCodes } from './gift-card-codes';
import { type CardDelivery, GiftCardNotices } from './gift-card-notices';
import { addingOnce } from '../common/once/adding-once';
import {
	type WaitingList,
	type WaitingMessageOutcome,
	WaitingMessages,
	withoutWaiting,
} from '../infra/waiting-messages';

const paise = (rupees: number): number => Math.round(rupees * 100);
const rupees = (p: number): number => p / 100;
const PURCHASED: ReadonlySet<string> = new Set(PURCHASED_ORDER_STATUSES);
/** Money in or out of a card, by the kind of move. */
const OUT: ReadonlySet<GiftCardEntryKind> = new Set(['spent', 'expired', 'refunded_to_buyer', 'refund_undone']);

/** An order's bought gift cards (none on an older order). */
const giftCardLines = (order: Pick<Order, 'giftCards'>): OrderGiftCard[] => order.giftCards ?? [];

/**
 * How long one issuer holds an order while it makes its cards (MC-11). A claim that ends unreleased (the copy stopped)
 * is taken over by the next round.
 */
const ISSUE_CLAIM_MS = 2 * 60_000;

/** A card somebody bought that still holds good: stopped, paid back or given away by us, it isn't sent. */
const mayBeSent = ({ blocked, refundedAt, kind }: GiftCard): boolean => !blocked && !refundedAt && kind === 'sold';
/** Who a card sent again goes to: whoever has added it to an account, else the person it was bought for. */
const holderOr = ({ heldBy }: GiftCard): 'holder' | 'recipient' => (heldBy ? 'holder' : 'recipient');
const notSent = () => new ConflictException(codedRefusal('gift_card_not_sent', 'The card could not be sent', 'id'));

/** Lots read at a time when the round looks for reminders to send. */
const REMIND_PAGE = 200;
/** Orders read at a time when the round looks for those whose last gift card has gone. */
const ORDER_PAGE = 200;

/** The end of an Indian day, as an instant: a lapse is booked on the lot's last day. */

export interface Actor {
	id: string | null;
	name: string | null;
}

/** What the checkout plans to draw from the gift card balance, and the block it shows. */
export interface GiftCardPlan {
	view: CheckoutGiftCards | null;
	draws: LotDraw[];
	/** Promotional money among the draws: a discount on the goods, never a payment. */
	promoPaise: number;
}

/**
 * Gift cards (brief "Gift cards: buying, giving, spending and the books", approved 7 Dec 2026). One balance per customer
 * made of dated lots: cards are issued when their order is paid, sent now, on a date or to the buyer to give, added to
 * an account once by their code, spent at checkout soonest expiry first, given back as new lots by refunds (the 90-day
 * grace once per amount), given back to the same lots when an order is never paid, lapsed into income on their last day,
 * and reminded 30 and 7 days before. Every move writes one statement entry and, where money moves, posts its journal.
 */
@Injectable()
export class GiftCardsService {
	private readonly logger = new Logger('GiftCards');

	constructor(
		@Inject(GIFT_CARD_REPOSITORY) private readonly cards: GiftCardRepository,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(GIFT_CARD_CODES) private readonly codes: GiftCardCodes,
		private readonly catalogue: GiftCardCatalogueService,
		private readonly books: BooksPostingService,
		private readonly ledger: LedgerService,
		private readonly numbers: DocumentNumbersService,
		private readonly log: EditLogService,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: AdminOrderRepository,
		@Inject(ORDER_PAYMENT_REPOSITORY) private readonly payments: OrderPaymentRepository,
		@Inject(CUSTOMER_REPOSITORY) private readonly customers: Pick<CustomerRepository, 'findById' | 'findManyByIds'>,
		@Inject(GENERAL_LEDGER_REPOSITORY) private readonly journal: Pick<GeneralLedgerRepository, 'balancesAt'>,
		@Optional() @Inject(GiftCardNotices) private readonly notices: GiftCardNotices | null = null,
		/** Cards set for a moment go by a delayed job (owner, 7 Dec 2026); the round catches any it missed. */
		@Optional() @Inject(GIFT_CARD_SEND_QUEUE) private readonly queue: GiftCardSendQueuePort | null = null,
		/** The month the company's books year starts in (Settings › Company); without it, that setting's default. */
		@Optional()
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getProfile'> | null = null,
		/** Which day a promotional card may end on. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
		@Inject(WaitingMessages) private readonly waiting: WaitingList = withoutWaiting(),
	) {
		waiting.onSend('gift_card', (message) => this.sendLate(message));
	}

	/* ------------------------------------------------------------------ the ledger */

	/** Gift cards outstanding; books set up before CH-COMMON v12 get it at first use (no migration). */
	private outstandingLedger(): Promise<string> {
		return this.ledger.ensureRoleLedger(
			'gift_cards_outstanding',
			GIFT_CARDS_OUTSTANDING_LEDGER_NAME,
			'current_liabilities',
			null,
		);
	}

	/* ------------------------------------------------------------------ a card's state */

	/**
	 * A card's chip and soonest open day, worked out again from its lots. The card and its lots are read and the two
	 * fields written in one transaction (the caller's, or one of its own), so a stop, a claim or a spend at the same
	 * moment makes it run again and is never written over.
	 */
	private refresh(cardId: string, today: string, context?: TransactionContext): Promise<GiftCard> {
		if (context) return this.restate(cardId, today, context);
		return this.tx.withTransaction((own) => this.restate(cardId, today, own));
	}

	private async restate(cardId: string, today: string, context: TransactionContext): Promise<GiftCard> {
		const card = (await this.cards.getCard(cardId, context)) as GiftCard;
		const lots = await this.cards.lotsOfCard(cardId, context);
		const open = drawOrder(lots.filter((lot) => spendable(lot, today)));
		const at = new Date().toISOString();
		return this.cards.saveCardState(
			cardId,
			{
				status: cardStatus({ card, lots }, today, at),
				nextExpiresOn: open[0]?.expiresOn ?? null,
				updatedAt: at,
			},
			context,
		);
	}

	/** The account's spendable balance on a day: lots with money, in date, whose card isn't blocked. */
	private async balanceOf(customerId: string, today: string, context?: TransactionContext): Promise<number> {
		return spendableINR(await this.usableLots(customerId, context), today);
	}

	private async usableLots(customerId: string, context?: TransactionContext): Promise<GiftCardLot[]> {
		// One after the other: inside a transaction, one session runs one operation at a time (MongoDB refuses a second).
		const lots = await this.cards.lotsOfCustomer(customerId, context);
		const held = await this.cards.cardsHeldBy(customerId, context);
		const stopped = new Set(held.filter((card) => card.blocked || card.refundedAt).map((card) => card.id));
		return lots.filter((lot) => !stopped.has(lot.cardId));
	}

	private async entry(
		input: Omit<GiftCardEntry, 'id' | 'promotional' | 'note' | 'by' | 'voucherNumber' | 'until' | 'party'> &
			Partial<Pick<GiftCardEntry, 'promotional' | 'note' | 'by' | 'voucherNumber' | 'until' | 'party'>>,
		context?: TransactionContext,
	): Promise<GiftCardEntry> {
		const earlier = await this.cards.findEntryByKey(input.key, context);
		if (earlier) return earlier;
		const amount = Math.abs(input.amountINR);
		return this.cards.insertEntry(
			{
				id: `gce_${randomUUID()}`,
				promotional: false,
				note: '',
				by: null,
				voucherNumber: null,
				until: null,
				party: null,
				...input,
				amountINR: OUT.has(input.kind) ? 0 - amount : amount,
			},
			context,
		);
	}

	/* ------------------------------------------------------------------ issuing */

	/**
	 * The cards a paid order bought: each made once (a card already made for the line is reused), its code kept only as a
	 * hash and a sealed copy, its loaded lot dated by the validity setting, its sale journal posted (customer advance to
	 * Gift cards outstanding, no GST), and the order marked. Cards to send now or to give go out at once; an order of
	 * gift cards alone is delivered when its last card has gone (`closeOrder`).
	 *
	 * MC-11 (owner, 12 Dec 2026): one issuer at a time per order (the payment that placed it, or a round in any API
	 * copy) by a claim on the order; the store's one-card-per-line key holds even when two meet anyway, and the one that
	 * finds the card already made returns it without marking, sending or booking anything.
	 */
	async issueForOrder(orderId: string, now = new Date()): Promise<GiftCard[]> {
		const order = await this.orders.findById(orderId);
		if (!order || !PURCHASED.has(order.status)) return [];
		const waiting = giftCardLines(order).filter((line) => !line.cardId && !line.refundedAt);
		if (!waiting.length) return [];
		const until = new Date(now.getTime() + ISSUE_CLAIM_MS).toISOString();
		if (!(await this.orders.claimGiftCardIssue(order.id, until, now.toISOString()))) return [];
		try {
			return await this.issueClaimed(order, waiting, now);
		} finally {
			await this.orders.releaseGiftCardIssue(order.id, until);
		}
	}

	/** `issueForOrder` once the order is claimed. */
	private async issueClaimed(order: Order, waiting: readonly OrderGiftCard[], now: Date): Promise<GiftCard[]> {
		const settings = await this.catalogue.settings();
		const ledgerId = await this.outstandingLedger();
		// The cards this call marks on the order and sends: those it made, and any made before for a line the order
		// doesn't name yet (a save that failed after the card was made).
		const mine = new Map<string, GiftCard>();
		const cards: GiftCard[] = [];
		const existing = await this.cards.cardsForOrder(order.id);
		for (const line of waiting) {
			const found = existing.find((candidate) => candidate.lineId === line.lineId);
			const { card, ours } = found
				? { card: found, ours: true }
				: await this.makeSoldCard(order, line, settings.validityMonths, ledgerId, now);
			cards.push(card);
			if (ours) mine.set(line.lineId, card);
		}
		if (mine.size) {
			await this.markOrder(order.id, mine, now);
			for (const card of mine.values()) await this.sendIfDue(card, now);
			// Cards for the buyer to give have nothing left to send, whether or not their email went.
			await this.closeOrder(order.id, now);
		}
		return cards;
	}

	/**
	 * One line's card, made inside its own transaction. `ours` is false when another issuer made the line's card first:
	 * found inside the transaction, or refused by the store's key when both wrote at once. That card is returned and
	 * nothing more is made, booked or sent.
	 */
	private async makeSoldCard(
		order: Order,
		line: OrderGiftCard,
		months: number,
		ledgerId: string,
		now: Date,
	): Promise<{ card: GiftCard; ours: boolean }> {
		const at = now.toISOString();
		const soldOn = istDay(now);
		const expiresOn = soldCardExpiry(soldOn, months);
		const code = this.codes.newCode();
		const id = `gc_${randomUUID()}`;
		const boughtBy = { customerId: order.buyer?.customerId ?? order.userId, name: order.buyer?.name ?? '' };
		const card: GiftCard = {
			id,
			last4: code.slice(-4),
			kind: 'sold',
			status: line.delivery === 'send' && line.sendAt && line.sendAt > at ? 'scheduled' : 'not_added',
			amountINR: line.amountINR,
			currency: line.currency,
			amount: line.amount,
			designId: line.designId,
			occasionId: line.occasionId,
			designVersion: line.designVersion,
			designName: line.designName,
			textTone: line.textTone,
			wordsSide: line.wordsSide,
			orderId: order.id,
			orderNumber: order.orderNumber,
			lineId: line.lineId,
			boughtBy,
			promo: null,
			delivery: line.delivery,
			recipientName: line.recipientName,
			recipientEmail: line.recipientEmail,
			// Kept as issued on purpose: the order's mobile, as the buyer typed it, is copied onto the card when it is
			// issued and never refreshed. Its SMS goes to it in any country (owner, 24 Dec 2026).
			recipientMobile: line.recipientMobile,
			message: line.message,
			fromName: line.fromName,
			sendAt: line.sendAt,
			sentAt: null,
			heldBy: null,
			addedAt: null,
			soldOn,
			expiresOn,
			nextExpiresOn: expiresOn,
			leftINR: line.amountINR,
			blocked: null,
			refundedAt: null,
			createdAt: at,
			updatedAt: at,
		};
		const lineCard = async (context?: TransactionContext): Promise<GiftCard | undefined> =>
			(await this.cards.cardsForOrder(order.id, context)).find((candidate) => candidate.lineId === line.lineId);
		try {
			return await this.tx.withTransaction(async (context) => {
				const other = await lineCard(context);
				if (other) return { card: other, ours: false };
				await this.cards.insertCard(
					card,
					{ codeHash: this.codes.hash(code), codeSealed: this.codes.seal(code) },
					context,
				);
				const lotId = `gcl_${randomUUID()}`;
				await this.cards.insertLot(
					{
						id: lotId,
						cardId: id,
						customerId: null,
						kind: 'loaded',
						amountINR: line.amountINR,
						leftINR: line.amountINR,
						expiresOn,
						addedOn: soldOn,
						why: { rule: 'validity', months },
						source: { orderId: order.id, orderNumber: order.orderNumber, document: null },
						lapsedOn: null,
						reminded: [],
						createdAt: at,
					},
					context,
				);
				const voucher = await this.books.giftCardSold(
					{ id, last4: card.last4, amountINR: line.amountINR, orderNumber: order.orderNumber },
					order.shipsFromLocationId ?? null,
					{ id: ledgerId },
					context,
				);
				await this.entry(
					{
						cardId: id,
						last4: card.last4,
						lotId,
						customerId: null,
						kind: 'sold',
						amountINR: line.amountINR,
						cardBalanceINR: line.amountINR,
						balanceINR: 0,
						orderId: order.id,
						orderNumber: order.orderNumber,
						document: voucher ? { type: 'journalVoucher', id: voucher.id, number: voucher.number } : null,
						voucherNumber: voucher?.number ?? null,
						party: boughtBy.name,
						key: `card:${id}:sold`,
						at,
					},
					context,
				);
				return { card: { ...card }, ours: true };
			});
		} catch (error) {
			if (!(error instanceof GiftCardLineIssuedError)) throw error;
			// Refused by the key, so the line's card exists: the other issuer's.
			return { card: (await lineCard()) as GiftCard, ours: false };
		}
	}

	/** The order's gift card lines get their cards. */
	private async markOrder(orderId: string, made: ReadonlyMap<string, GiftCard>, now: Date): Promise<void> {
		const at = now.toISOString();
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const order = (await this.orders.findById(orderId)) as Order;
			const giftCards = giftCardLines(order).map((line) => {
				const card = made.get(line.lineId);
				return card && !line.cardId ? { ...line, cardId: card.id, issuedAt: at } : line;
			});
			try {
				await this.orders.update({ ...order, giftCards }, order.revision);
				return;
			} catch (error) {
				// Someone saved the order meanwhile: read it again and mark it once more.
				if (attempt === 2) throw error;
			}
		}
	}

	/**
	 * NA-21: an order of gift cards alone ends with its last card (`giftCardOrderEnd`): delivered once nothing of it is
	 * left to send, cancelled when every card's money went back before any stood. Asked after each card has gone, in a
	 * transaction of its own: of two cards that go at the same moment, the one written later finds both gone. The round
	 * asks again for one that was missed. Orders with goods end with their parcels.
	 */
	private async closeOrder(orderId: string, now: Date): Promise<void> {
		try {
			await this.tx.withTransaction(async (context) => {
				const order = await this.orders.findById(orderId);
				const ended = order ? await this.ended(order, now, context) : null;
				if (ended) await this.orders.update(ended, ended.revision, context);
			});
		} catch (error) {
			this.logger.warn(`Order ${orderId} not closed after its gift cards went: ${String(error)}`);
		}
	}

	/** The order as its gift cards end it, or null when it doesn't end now. */
	private async ended(order: Order, now: Date, context?: TransactionContext): Promise<Order | null> {
		const lines = giftCardLines(order);
		if (order.lines.length || order.status !== 'placed' || !lines.length) return null;
		if (lines.some((line) => !line.cardId && !line.refundedAt)) return null;
		const cards = await this.cards.cardsForOrder(order.id, context);
		const to = giftCardOrderEnd(cards.filter((card) => lines.some((line) => line.cardId === card.id)));
		if (!to) return null;
		const at = now.toISOString();
		return {
			...order,
			status: to,
			statusTimeline: [...order.statusTimeline, { status: to, at }],
			closedAt: at,
			history: [
				...order.history,
				{
					at,
					by: null,
					byName: 'Gift cards',
					kind: 'status',
					from: order.status,
					to,
					comment: null,
					messages: [],
					detail: { reason: to === 'delivered' ? 'giftCardsSent' : 'giftCardsRefunded' },
				},
			],
		};
	}

	/* ------------------------------------------------------------------ sending */

	/**
	 * A card goes out now unless it waits for its moment (a delayed job then sends it; the round catches any the job
	 * missed, so an order is complete also when the queue doesn't take one); "give it yourself" goes to the buyer at once.
	 */
	private async sendIfDue(card: GiftCard, now: Date): Promise<void> {
		if (card.sentAt || card.kind !== 'sold') return;
		if (card.delivery === 'send' && card.sendAt && Date.parse(card.sendAt) > now.getTime()) {
			await this.queue?.schedule(card.id, new Date(card.sendAt)).catch((error: unknown) => {
				this.logger.warn(`Gift card ${card.id} goes with the round: ${(error as Error).message}`);
			});
			return;
		}
		await this.send(card, now);
	}

	/** The delayed job's work: the card goes now if its moment has come and it hasn't gone (sends nothing twice). */
	async sendScheduled(cardId: string, now = new Date()): Promise<boolean> {
		const card = await this.cards.getCard(cardId);
		if (!card || card.sentAt || !mayBeSent(card)) return false;
		if (card.sendAt && Date.parse(card.sendAt) > now.getTime()) return false;
		return this.send(card, now);
	}

	/** Where a card goes and what it carries; null when its code can't be read. */
	private async delivery(card: GiftCard, to: 'recipient' | 'holder'): Promise<CardDelivery | null> {
		const sealed = await this.cards.sealedCode(card.id);
		const code = sealed ? this.codes.unseal(sealed) : null;
		if (!code) return null;
		const self = card.delivery === 'self' && to === 'recipient';
		const account = to === 'holder' ? card.heldBy?.customerId : self ? card.boughtBy?.customerId : null;
		const ofAccount = account ? ((await this.customers.findById(account))?.email ?? null) : null;
		return {
			code,
			link: this.codes.link(card.id),
			email: to === 'holder' || self ? ofAccount : card.recipientEmail,
			mobile: to === 'holder' || self ? null : card.recipientMobile,
			self,
		};
	}

	/** Sends the card and records it; a failure leaves it for the next round. */
	private async send(
		card: GiftCard,
		now: Date,
		to: 'recipient' | 'holder' = 'recipient',
		again?: string,
	): Promise<boolean> {
		const delivery = this.notices && (await this.delivery(card, to));
		if (!delivery) return false;
		const sent = await this.notices.sendCard(card, { ...delivery, again });
		// A card sent again is as it was.
		if (!sent || card.sentAt) return sent;
		// The email takes time: only the moment it went is written, so a claim, a spend or a stop made meanwhile stays.
		await this.cards.markCardSent(card.id, now.toISOString());
		await this.refresh(card.id, istDay(now));
		if (card.orderId) await this.closeOrder(card.orderId, now);
		return true;
	}

	/* ------------------------------------------------------------------ adding a code */

	/**
	 * Adds a card to the signed-in account by its code (or the card's own link): once, never to two accounts, with adding
	 * paused for 15 minutes after 5 wrong codes in an hour. "₹5,000 added, usable until 7 Dec 2027."
	 */
	async add(customerId: string, input: { code?: string; link?: string }, now = new Date()): Promise<GiftCardAdded> {
		const since = new Date(now.getTime() - GIFT_CARD_WRONG_CODES_WINDOW_MINUTES * 60_000).toISOString();
		const paused = addingPausedUntil(await this.cards.wrongCodesSince(customerId, since), now, {
			allowed: GIFT_CARD_WRONG_CODES_ALLOWED,
			windowMinutes: GIFT_CARD_WRONG_CODES_WINDOW_MINUTES,
			pauseMinutes: GIFT_CARD_ADDING_PAUSE_MINUTES,
		});
		if (paused)
			throw new HttpException(
				codedRefusal('gift_card_adding_paused', 'Too many wrong codes; try again later', 'code', {
					until: paused.toISOString(),
				}),
				HttpStatus.TOO_MANY_REQUESTS,
			);
		const card = await this.findTyped(input);
		const today = istDay(now);
		const wrong = async (): Promise<never> => {
			await this.cards.addWrongCode(customerId, now.toISOString());
			throw new BadRequestException(codedRefusal('gift_card_code_wrong', 'That code does not work', 'code'));
		};
		if (!card || card.refundedAt) return wrong();
		if (card.heldBy?.customerId === customerId)
			throw new ConflictException(codedRefusal('gift_card_already_added', 'Already on your account', 'code'));
		if (card.heldBy) return wrong();
		if (card.blocked)
			throw new ConflictException(codedRefusal('gift_card_blocked', 'This card is stopped', 'code'));
		const lots = await this.cards.lotsOfCard(card.id);
		if (!lots.some((lot) => spendable(lot, today)))
			throw new ConflictException(codedRefusal('gift_card_expired', 'This card has expired', 'code'));
		const customer = await this.customers.findById(customerId);
		const at = now.toISOString();
		const added = await this.tx.withTransaction(async (context) => {
			// The code opened the card as it was read above. It is read again here, so the card goes to the first account
			// that takes it: another add, a stop or a refund at the same moment makes this transaction run again and
			// find the card taken, never a second account told it was added.
			const current = await this.cards.getCard(card.id, context);
			if (!current || current.heldBy || current.blocked || current.refundedAt) return null;
			const before = await this.balanceOf(customerId, today, context);
			await this.cards.assignLots(card.id, customerId, context);
			await this.cards.saveCard(
				{
					...current,
					// The name of the day, on purpose: the admin's list and page read the account's name of now (`holdersNow`).
					heldBy: { customerId, name: customer?.displayName ?? '' },
					addedAt: at,
					updatedAt: at,
				},
				context,
			);
			const saved = await this.refresh(card.id, today, context);
			const amountINR = spendableINR(lots, today);
			const balanceINR = rupees(paise(before) + paise(amountINR));
			await this.entry(
				{
					cardId: card.id,
					last4: card.last4,
					lotId: null,
					customerId,
					kind: 'added',
					promotional: card.kind === 'promotional',
					amountINR: 0,
					cardBalanceINR: amountINR,
					balanceINR,
					orderId: card.orderId,
					orderNumber: card.orderNumber,
					document: null,
					party: card.kind === 'promotional' ? null : card.fromName || card.boughtBy?.name || null,
					key: `card:${card.id}:added`,
					at,
				},
				context,
			);
			return {
				cardId: card.id,
				last4: card.last4,
				amountINR,
				expiresOn: cardExpiresOn(saved, lots, today),
				balanceINR,
			};
		});
		// Taken meanwhile: the same press again is told what the card is now (already added, stopped, or a wrong code).
		return added ?? this.add(customerId, input, now);
	}

	/** The card a typed code or a link names; null when neither does. */
	private async findTyped(input: { code?: string; link?: string }): Promise<GiftCard | null> {
		if (input.link) {
			const cardId = this.codes.cardOfLink(input.link);
			return cardId ? this.cards.getCard(cardId) : null;
		}
		const code = normalizeCode(input.code ?? '');
		if (!code) return null;
		for (const hash of this.codes.candidates(code)) {
			const card = await this.cards.findByCodeHash(hash);
			if (card) return card;
		}
		return null;
	}

	/** The card a link opens, for the shop's add page: what it is and from whom, until when; never its code. */
	async linkView(link: string, locale: string, now = new Date()): Promise<ShopGiftCardLink> {
		const found = link ? await this.findTyped({ link }) : null;
		if (!found || found.refundedAt)
			throw new NotFoundException(codedRefusal('gift_card_not_found', 'No such card', 'link'));
		const today = istDay(now);
		const card = await this.refresh(found.id, today);
		const design = card.designId
			? (await this.catalogue.listDesigns()).find((d) => d.id === card.designId)
			: undefined;
		const art = [design?.art, ...(design?.history ?? [])].find((a) => a?.version === card.designVersion);
		return {
			amountINR: card.amountINR,
			recipientName: card.recipientName,
			fromName: card.fromName,
			message: card.message,
			designName: card.designName[locale] || card.designName['en'] || '',
			textTone: card.textTone,
			wordsSide: card.wordsSide,
			sizes: art?.sizes ?? [],
			expiresOn: card.nextExpiresOn ?? card.expiresOn,
			added: !!card.heldBy,
			usable: !card.blocked && card.nextExpiresOn !== null,
		};
	}

	/* ------------------------------------------------------------------ checkout */

	/**
	 * The gift card balance at checkout, before the wallet: what it would take (soonest expiry first, promotional money
	 * only up to the goods), and the lots it draws. With a gift card in the bag it is switched off (owner, 7 Dec 2026:
	 * gift card balance never pays for a gift card).
	 */
	async plan(
		customerId: string,
		input: {
			duePaise: number;
			goodsPaise: number;
			giftCardInBag: boolean;
			use: boolean;
			inrPerUnit: number | null;
			/** What the shopper's own unpaid shop orders drew: planned as given back, since Pay takes it from them. */
			waiting: readonly GiftCardDraw[];
		},
		convert: (amountINR: number) => number,
		now = new Date(),
	): Promise<GiftCardPlan> {
		const today = istDay(now);
		const lots = lotsWithReturned(await this.usableLots(customerId), input.waiting);
		const balanceINR = spendableINR(lots, today);
		if (balanceINR <= 0) return { view: null, draws: [], promoPaise: 0 };
		const blocked = input.giftCardInBag ? ('giftCardInBag' as const) : null;
		const draws = input.use && !blocked ? drawLots(lots, input.duePaise, today, input.goodsPaise) : [];
		const takes = draws.reduce((sum, draw) => sum + draw.paise, 0);
		const cards = new Map((await this.cards.cardsHeldBy(customerId)).map((card) => [card.id, card]));
		return {
			draws,
			promoPaise: draws.filter((d) => d.lot.kind === 'promotional').reduce((sum, d) => sum + d.paise, 0),
			view: {
				balanceINR,
				takesINR: rupees(takes),
				takes: convert(rupees(takes)),
				blocked,
				draws: draws.map(({ lot, paise: amount }) => ({
					lotId: lot.id,
					last4: cards.get(lot.cardId)?.last4 ?? '',
					kind: lot.kind,
					orderNumber: lot.kind === 'refund' ? lot.source.orderNumber : null,
					amountINR: rupees(amount),
					expiresOn: lot.expiresOn,
				})),
			},
		};
	}

	/**
	 * Takes the planned draws off their lots in the order's own transaction: refused with `gift_card_balance_changed`
	 * when a lot no longer holds its share. The sold money becomes a received payment of its own (a tender: Gift cards
	 * outstanding to the customer advance); promotional money is recorded for the order's discount.
	 */
	async take(
		order: Order,
		draws: readonly LotDraw[],
		share: { soldTakes: number },
		context: TransactionContext,
		now: Date,
	): Promise<{ payment: OrderPayment | null; discounts: GiftCardDraw[] }> {
		const customerId = order.buyer?.customerId ?? order.userId;
		if (!customerId || !draws.length) return { payment: null, discounts: [] };
		const today = istDay(now);
		const at = now.toISOString();
		let balance = paise(await this.balanceOf(customerId, today, context));
		for (const draw of draws) {
			if (!(await this.cards.takeFromLot(draw.lot.id, draw.paise, context)))
				throw new ConflictException(
					codedRefusal(
						'gift_card_balance_changed',
						'Your gift card balance changed; please check again',
						'giftCards',
					),
				);
		}
		const last4 = new Map<string, string>();
		for (const draw of draws) {
			const card = (await this.cards.getCard(draw.lot.cardId, context)) as GiftCard;
			last4.set(card.id, card.last4);
		}
		const all = paymentDraws(draws, (cardId) => last4.get(cardId) as string);
		const sold = all.filter((draw) => draw.lotKind !== 'promotional');
		const discounts = all.filter((draw) => draw.lotKind === 'promotional');
		let payment: OrderPayment | null = null;
		if (sold.length) {
			const paymentId = `pay_${randomUUID()}`;
			payment = giftCardPayment({
				id: paymentId,
				order,
				share: {
					takesINR: rupees(sold.reduce((sum, d) => sum + paise(d.amountINR), 0)),
					takes: share.soldTakes,
				},
				draws: sold,
				// N4: which paper a gift card's money takes when it is used is one entry of core `MONEY_PAPERS`; a voucher
				// is counted by the GST registration of the place the order ships from, else the home registration.
				receiptNumber: await this.numbers.issue(
					{ money: 'giftCardSpend' },
					{
						date: now,
						locationId: order.shipsFromLocationId ?? null,
						holder: { kind: 'payment', id: paymentId },
						by: null,
					},
					context,
				),
				ledgerId: await this.outstandingLedger(),
				receivedOn: istDay(now),
				recordedBy: null,
				at,
			});
			await this.payments.save(payment, context);
			await this.books.paymentReceived(payment, order, context, null);
		}
		for (const draw of all) {
			balance -= paise(draw.amountINR);
			const card = await this.refresh(draw.cardId, today, context);
			await this.entry(
				{
					cardId: draw.cardId,
					last4: draw.last4,
					lotId: draw.lotId,
					customerId,
					kind: 'spent',
					promotional: draw.lotKind === 'promotional',
					amountINR: draw.amountINR,
					cardBalanceINR: card.leftINR,
					balanceINR: rupees(Math.max(0, balance)),
					orderId: order.id,
					orderNumber: order.orderNumber,
					// Sold money always made the payment above; promotional money is the order's discount.
					...(draw.lotKind === 'promotional'
						? { document: { type: 'order', id: order.id, number: order.orderNumber }, voucherNumber: null }
						: {
								document: {
									type: 'orderPayment',
									id: (payment as OrderPayment).id,
									number: (payment as OrderPayment).receiptNumber,
								},
								voucherNumber: (payment as OrderPayment).receiptNumber,
							}),
					key: `order:${order.id}:spent:${draw.lotId}`,
					at,
				},
				context,
			);
		}
		return { payment, discounts };
	}

	/**
	 * An order never paid (the unpaid sweep) gives its gift card money back to the SAME lots, with their own dates: it was
	 * never a sale, so no grace (and an abandoned order never stretches a date). The payment is void and its receipt
	 * reversed; promotional money comes back too.
	 */
	async returnSpend(order: Order, context: TransactionContext, now: Date): Promise<void> {
		const customerId = order.buyer?.customerId ?? order.userId;
		const spent = (await this.payments.listByOrder(order.id)).filter(
			(p) => p.method === 'giftCard' && p.state === 'received',
		);
		// B10-PROMO: promotional money a cancel already gave back as a new lot is not given to its old lot as well.
		const draws = drawsToReturn(order, spent);
		if (!draws.length) return;
		const today = istDay(now);
		const at = now.toISOString();
		for (const payment of spent) {
			await this.payments.save({ ...payment, state: 'void' }, context);
			await this.books.paymentUndone(payment, istDay(now), context, null);
		}
		let balance = customerId ? paise(await this.balanceOf(customerId, today, context)) : 0;
		for (const draw of draws) {
			// Claimed by its entry's key: a second round (a payment reaching the order after it was cancelled) gives
			// nothing back twice, promotional money included.
			const key = `order:${order.id}:returned:${draw.lotId}`;
			if (await this.cards.findEntryByKey(key, context)) continue;
			await this.cards.giveToLot(draw.lotId, paise(draw.amountINR), context);
			balance += paise(draw.amountINR);
			const card = await this.refresh(draw.cardId, today, context);
			await this.entry(
				{
					cardId: draw.cardId,
					last4: draw.last4,
					lotId: draw.lotId,
					customerId: customerId ?? null,
					kind: 'spend_returned',
					promotional: draw.lotKind === 'promotional',
					amountINR: draw.amountINR,
					cardBalanceINR: card.leftINR,
					balanceINR: rupees(balance),
					orderId: order.id,
					orderNumber: order.orderNumber,
					document: { type: 'order', id: order.id, number: order.orderNumber },
					until: draw.expiresOn,
					key,
					at,
				},
				context,
			);
		}
	}

	/* ------------------------------------------------------------------ refunds */

	/** B7-ED5: the card lot a refund made for one of its lots, still whole (nothing spent from it); null when none is. */
	private async wholeRefundLot(
		document: { type: string; id: string },
		lot: GiftCardRefundLot,
		context?: TransactionContext,
	): Promise<GiftCardLot | null> {
		const lots = await this.cards.lotsOfCard(lot.cardId, context);
		return (
			lots.find(
				(row) =>
					// B10-PROMO: a promotional share came back as a promotional lot.
					row.kind === (lot.why.rule === 'promotional' ? 'promotional' : 'refund') &&
					row.source.document?.type === document.type &&
					row.source.document.id === document.id &&
					row.expiresOn === lot.until &&
					paise(row.amountINR) === paise(lot.backINR) &&
					paise(row.leftINR) === paise(row.amountINR),
			) ?? null
		);
	}

	/**
	 * B7-ED5 (the approved rule "Gift card: only while the new lot is unspent"): whether every lot a refund put back on
	 * its gift cards is still whole, so Reverse this refund may take them back.
	 */
	async refundLotsWhole(
		document: { type: string; id: string },
		lots: readonly GiftCardRefundLot[],
		context?: TransactionContext,
	): Promise<boolean> {
		for (const lot of lots) if (!(await this.wholeRefundLot(document, lot, context))) return false;
		return true;
	}

	/**
	 * B7-ED5: a refund reversed takes its new lots back off the cards while they are whole, in the undo's own
	 * transaction: each lot emptied (refused, `credit_note_refund_undo_refused:gift_card_spent`, when any of it went meanwhile), its card refreshed, a
	 * `refund_undone` entry once per key, and the draws it came back to lowered again (latest expiry first, as they
	 * rose). The caller reverses the refund's entry and saves the payments returned here.
	 */
	async takeBackRefund(
		payments: readonly OrderPayment[],
		lots: readonly GiftCardRefundLot[],
		input: {
			orderId: string;
			orderNumber: string;
			document: { type: string; id: string; number: string | null };
			by: string | null;
			round: number;
		},
		context: TransactionContext,
		now: Date,
	): Promise<OrderPayment[]> {
		const today = istDay(now);
		const at = now.toISOString();
		const changed = payments.map((payment) => ({
			...payment,
			giftCardDraws: (payment.giftCardDraws ?? []).map((draw) => ({ ...draw })),
		}));
		for (const [index, lot] of lots.entries()) {
			// A card can take two lots to the same day (the once and the grace parts): each is its own move.
			const key = `${input.document.type}:${input.document.id}:refund_undone~${input.round}:${lot.cardId}:${lot.until}:${index}`;
			if (await this.cards.findEntryByKey(key, context)) continue;
			const row = await this.wholeRefundLot(input.document, lot, context);
			if (!row || !(await this.cards.takeFromLot(row.id, paise(row.amountINR), context)))
				throw new ConflictException(accountsRefusal('credit_note_refund_undo_refused:gift_card_spent'));
			const card = (await this.cards.getCard(lot.cardId, context)) as GiftCard;
			const holder = card.heldBy?.customerId ?? null;
			const saved = await this.refresh(card.id, today, context);
			await this.entry(
				{
					cardId: card.id,
					last4: card.last4,
					lotId: row.id,
					customerId: holder,
					kind: 'refund_undone',
					// B10-PROMO: promotional balance taken back is no money owed, as it was when it came back.
					promotional: row.kind === 'promotional',
					amountINR: row.amountINR,
					cardBalanceINR: saved.leftINR,
					balanceINR: holder ? await this.balanceOf(holder, today, context) : 0,
					orderId: input.orderId,
					orderNumber: input.orderNumber,
					document: input.document,
					voucherNumber: input.document.number,
					by: input.by,
					key,
					at,
				},
				context,
			);
			let left = paise(row.amountINR);
			for (const draw of changed
				.flatMap((payment) => payment.giftCardDraws)
				.filter(
					(d) => d.cardId === lot.cardId && (d.lotKind === 'promotional') === (row.kind === 'promotional'),
				)
				.sort((a, b) => b.expiresOn.localeCompare(a.expiresOn))) {
				const take = Math.min(paise(draw.refundedINR), left);
				draw.refundedINR = rupees(paise(draw.refundedINR) - take);
				left -= take;
			}
		}
		return changed;
	}

	/**
	 * Where a gift card payment's refund of `amountINR` goes, before it is made: new lots, the latest expiry first, each
	 * dated max(its lot's date, the refund day + 90 days), or a refund lot's own date (once per amount).
	 */
	refundPreview(
		payment: Pick<OrderPayment, 'giftCardDraws'>,
		amountINR: number,
		refundDay: string,
	): GiftCardRefundLot[] {
		return refundPreviewLots(payment.giftCardDraws ?? [], paise(amountINR), refundDay);
	}

	/**
	 * A refund's gift card share comes back as new lots on the cards it was drawn from, on their holder's account, in the
	 * refund's own transaction; the payment's draws record what came back. The caller posts the money (its credit note or
	 * refund voucher credits Gift cards outstanding) and saves the payment returned here.
	 *
	 * B10-PROMO (owner, 22 Dec 2026): a promotional draw's share comes back as a promotional lot on the same card, usable
	 * until the promotion's own date (never a fresh one), its entry marked promotional so the books' check leaves it out;
	 * a promotion already ended makes no lot, though its draw records the share as used. Copied values: the lot's amount
	 * and date are written in this same transaction; its date is the draw's, kept as issued on purpose.
	 */
	async refundToCards(
		payment: OrderPayment,
		amountINR: number,
		input: {
			orderId: string;
			orderNumber: string;
			document: { type: string; id: string; number: string | null };
			by: string | null;
			/** B7-ED5: the refund's round after undos (left out: the first), so its entries are never taken for earlier ones. */
			round?: number;
		},
		context: TransactionContext,
		now: Date,
	): Promise<{ lots: GiftCardRefundLot[]; payment: OrderPayment }> {
		const today = istDay(now);
		const at = now.toISOString();
		const draws = (payment.giftCardDraws ?? []).map((draw) => ({ ...draw }));
		const lots: GiftCardRefundLot[] = [];
		for (const back of refundBacks(payment.giftCardDraws ?? [], paise(amountINR), today)) {
			// The draw it came from records what has come back, an ended promotion's share too (it is never offered again).
			const draw = draws.find((d) => d.lotId === back.draw.lotId) as GiftCardDraw;
			draw.refundedINR = rupees(paise(draw.refundedINR) + back.paise);
			if (back.ended) continue;
			const promotional = back.draw.lotKind === 'promotional';
			const lot: GiftCardRefundLot = {
				cardId: back.draw.cardId,
				last4: back.draw.last4,
				paidINR: back.draw.amountINR,
				backINR: rupees(back.paise),
				until: back.until,
				why: back.why,
			};
			lots.push(lot);
			const card = (await this.cards.getCard(lot.cardId, context)) as GiftCard;
			const holder = card.heldBy?.customerId ?? null;
			const before = holder ? paise(await this.balanceOf(holder, today, context)) : 0;
			const lotId = `gcl_${randomUUID()}`;
			await this.cards.insertLot(
				{
					id: lotId,
					cardId: card.id,
					customerId: holder,
					kind: promotional ? 'promotional' : 'refund',
					amountINR: lot.backINR,
					leftINR: lot.backINR,
					expiresOn: lot.until,
					addedOn: today,
					why: lot.why,
					source: { orderId: input.orderId, orderNumber: input.orderNumber, document: input.document },
					lapsedOn: null,
					reminded: [],
					createdAt: at,
				},
				context,
			);
			const saved = await this.refresh(card.id, today, context);
			await this.entry(
				{
					cardId: card.id,
					last4: card.last4,
					lotId,
					customerId: holder,
					kind: 'refund',
					promotional,
					amountINR: lot.backINR,
					cardBalanceINR: saved.leftINR,
					balanceINR: holder ? rupees(before + paise(lot.backINR)) : 0,
					orderId: input.orderId,
					orderNumber: input.orderNumber,
					document: input.document,
					voucherNumber: input.document.number,
					until: lot.until,
					by: input.by,
					// By the lot the money was drawn from: two lots of one card can end on one day, and each is its own line.
					key: `${input.document.type}:${input.document.id}:refund${input.round ? `~${input.round}` : ''}:${draw.lotId}`,
					at,
				},
				context,
			);
		}
		return { lots, payment: { ...payment, giftCardDraws: draws } };
	}

	/**
	 * B10-PROMO (owner, 22 Dec 2026: "Give it back to the card as promotional balance, usable until the promotion's own
	 * date; no money entry"): `sharePaise` of an order's promotional money (its `giftCardDiscounts`, a discount on the
	 * goods that was never a payment) goes back on a cancel or a credit note's refund, the latest expiry first: each part a
	 * new promotional lot on the same card until its draw's own date, or ended (no lot) when that date has passed today.
	 * Nothing is posted: the sale's books never held it. Each part is claimed by its entry's key (`key` and the draw's
	 * lot), so a second run makes no second lot (the store's one-entry-per-key index stops two copies at once). Returns the
	 * draws with what came back and the parts made, each with its share of `valuePaise`; the caller saves both on the
	 * order in this same transaction.
	 */
	async givePromoBack(
		order: Pick<Order, 'id' | 'orderNumber' | 'giftCardDiscounts'>,
		sharePaise: number,
		input: {
			key: string;
			reason: GiftCardPromoBack['reason'];
			by: string | null;
			/** The credit note whose refund gives it back, with its round; the order itself when left out. */
			document?: { type: 'creditNote'; id: string; number: string | null };
			round?: number;
			/** What the buyer paid for the pieces it is the share of (a credit note's pieces stay on the order). */
			valuePaise?: number;
		},
		context: TransactionContext,
		now: Date,
	): Promise<{ draws: GiftCardDraw[]; backs: GiftCardPromoBack[] }> {
		const today = istDay(now);
		const at = now.toISOString();
		const draws = (order.giftCardDiscounts ?? []).map((draw) => ({ ...draw }));
		const backs: GiftCardPromoBack[] = [];
		const document = input.document ?? { type: 'order' as const, id: order.id, number: order.orderNumber };
		const parts = promoBackShares(order.giftCardDiscounts ?? [], sharePaise, today);
		let valueLeft = input.valuePaise ?? 0;
		for (const [index, part] of parts.entries()) {
			const draw = draws.find((d) => d.lotId === part.draw.lotId) as GiftCardDraw;
			draw.refundedINR = rupees(paise(draw.refundedINR) + part.paise);
			// Each part carries its share of the pieces' value, the last what rounding leaves.
			const value =
				index === parts.length - 1
					? valueLeft
					: Math.round(((input.valuePaise ?? 0) * part.paise) / sharePaise);
			valueLeft -= value;
			const back = {
				drawLotId: draw.lotId,
				cardId: draw.cardId,
				last4: draw.last4,
				amountINR: rupees(part.paise),
				until: draw.expiresOn,
				ended: part.ended,
				reason: input.reason,
				document,
				round: input.round ?? 0,
				valueINR: rupees(value),
				on: today,
				at,
				by: input.by,
				undoneAt: null,
			};
			if (part.ended) {
				backs.push({ ...back, lotId: null });
				continue;
			}
			const key = `${input.key}:${draw.lotId}`;
			const earlier = await this.cards.findEntryByKey(key, context);
			if (earlier) {
				backs.push({ ...back, lotId: earlier.lotId });
				continue;
			}
			const card = (await this.cards.getCard(draw.cardId, context)) as GiftCard;
			const holder = card.heldBy?.customerId ?? null;
			const lotId = `gcl_${randomUUID()}`;
			await this.cards.insertLot(
				{
					id: lotId,
					cardId: card.id,
					customerId: holder,
					kind: 'promotional',
					amountINR: back.amountINR,
					leftINR: back.amountINR,
					// The promotion's own date, kept as issued on purpose: never a fresh year, never a grace.
					expiresOn: back.until,
					addedOn: today,
					why: { rule: 'promotional' },
					source: { orderId: order.id, orderNumber: order.orderNumber, document },
					lapsedOn: null,
					reminded: [],
					createdAt: at,
				},
				context,
			);
			const saved = await this.refresh(card.id, today, context);
			await this.entry(
				{
					cardId: card.id,
					last4: card.last4,
					lotId,
					customerId: holder,
					kind: 'refund',
					promotional: true,
					amountINR: back.amountINR,
					cardBalanceINR: saved.leftINR,
					balanceINR: holder ? await this.balanceOf(holder, today, context) : 0,
					orderId: order.id,
					orderNumber: order.orderNumber,
					document,
					until: back.until,
					by: input.by,
					key,
					at,
				},
				context,
			);
			backs.push({ ...back, lotId });
		}
		return { draws, backs };
	}

	/** B7-ED5 for B10-PROMO: whether every promotional lot a credit note's refund gave back is still whole (unspent). */
	async promoLotsWhole(backs: readonly Pick<GiftCardPromoBack, 'cardId' | 'lotId'>[]): Promise<boolean> {
		for (const back of backs.filter((row) => row.lotId)) {
			const lot = (await this.cards.lotsOfCard(back.cardId)).find((row) => row.id === back.lotId);
			if (!lot || paise(lot.leftINR) !== paise(lot.amountINR)) return false;
		}
		return true;
	}

	/**
	 * B7-ED5 for B10-PROMO (the approved rule "Gift card: only while the new lot is unspent"): a credit note's refund
	 * undone takes its promotional lots back off the cards while whole, in the undo's own transaction: each lot emptied
	 * (refused, `credit_note_refund_undo_refused:gift_card_spent`, when any of it went meanwhile), its card refreshed, a promotional `refund_undone` entry
	 * once per key. A credit note undone by a debit note takes back what is still on the lot (`spentStays`) and is never
	 * refused: its entry says how much was no longer there, and one that took nothing stays off the holder's statement.
	 * Returns what came off each part in paise (all of an ended one, so the next refund works it out afresh) and the
	 * order's draws lowered by it; the caller marks the parts undone on the order in this same transaction.
	 */
	async takeBackPromo(
		order: Pick<Order, 'id' | 'orderNumber' | 'giftCardDiscounts'>,
		backs: readonly GiftCardPromoBack[],
		input: { key: string; by: string | null; spentStays?: boolean },
		context: TransactionContext,
		now: Date,
	): Promise<{ draws: GiftCardDraw[]; taken: number[] }> {
		const today = istDay(now);
		const at = now.toISOString();
		const draws = (order.giftCardDiscounts ?? []).map((draw) => ({ ...draw }));
		const taken: number[] = [];
		for (const back of backs) {
			const asked = paise(back.amountINR);
			const key = `${input.key}:${back.lotId}`;
			const earlier = back.lotId ? await this.cards.findEntryByKey(key, context) : null;
			const off = earlier
				? paise(-earlier.amountINR)
				: back.lotId && input.spentStays
					? await this.leftOnLot(back.cardId, back.lotId, context)
					: asked;
			taken.push(off);
			const draw = draws.find((d) => d.lotId === back.drawLotId);
			if (draw) draw.refundedINR = rupees(Math.max(0, paise(draw.refundedINR) - off));
			if (!back.lotId || earlier) continue;
			if (off > 0 && !(await this.cards.takeFromLot(back.lotId, off, context)))
				throw new ConflictException(accountsRefusal('credit_note_refund_undo_refused:gift_card_spent'));
			const card = await this.refresh(back.cardId, today, context);
			const holder = off > 0 ? (card.heldBy?.customerId ?? null) : null;
			await this.entry(
				{
					cardId: card.id,
					last4: card.last4,
					lotId: back.lotId,
					customerId: holder,
					kind: 'refund_undone',
					promotional: true,
					amountINR: rupees(off),
					...(asked > off ? { notTakenINR: rupees(asked - off) } : {}),
					cardBalanceINR: card.leftINR,
					balanceINR: holder ? await this.balanceOf(holder, today, context) : 0,
					orderId: order.id,
					orderNumber: order.orderNumber,
					document: back.document,
					by: input.by,
					key,
					at,
				},
				context,
			);
		}
		return { draws, taken };
	}

	/** What a card's lot still holds, in paise. */
	private async leftOnLot(cardId: string, lotId: string, context: TransactionContext): Promise<number> {
		const lot = (await this.cards.lotsOfCard(cardId, context)).find((row) => row.id === lotId);
		return paise(lot?.leftINR ?? 0);
	}

	/* ------------------------------------------------------------------ the shopper's views */

	/** Account › Gift cards and wallet: the balance, the next lapse, every lot with its card, the statement's cards. */
	async mine(customerId: string, locale: string, walletINR: number, now = new Date()): Promise<ShopGiftCards> {
		const today = istDay(now);
		const [lots, held, designs] = await Promise.all([
			this.cards.lotsOfCustomer(customerId),
			this.cards.cardsHeldBy(customerId),
			this.catalogue.listDesigns(),
		]);
		const cards = new Map(held.map((card) => [card.id, card]));
		const sizes = new Map<string, GiftCardArtSize[]>();
		for (const design of designs)
			for (const art of [design.art, ...design.history])
				if (art) sizes.set(`${design.id}:${art.version}`, art.sizes);
		const usable = lots.filter((lot) => !cards.get(lot.cardId)?.blocked);
		const open = drawOrder(usable.filter((lot) => spendable(lot, today)));
		const next = open[0];
		const entries = await Promise.all(held.map((card) => this.cards.entriesOfCard(card.id)));
		const usedUpOn = new Map<string, string>();
		for (const entry of entries.flat())
			if (entry.kind === 'spent' && entry.lotId) usedUpOn.set(entry.lotId, istDay(entry.at));
		return {
			balanceINR: spendableINR(usable, today),
			nextExpiry: next ? { amountINR: next.leftINR, on: next.expiresOn } : null,
			walletINR,
			cards: held.map((card) => ({
				cardId: card.id,
				last4: card.last4,
				fromName: card.fromName || card.boughtBy?.name || '',
			})),
			lots: lots
				.map((lot) => {
					const card = cards.get(lot.cardId) as GiftCard;
					const state = card.blocked
						? ('blocked' as const)
						: spendable(lot, today)
							? ('active' as const)
							: paise(lot.leftINR) > 0 || lot.lapsedOn
								? ('expired' as const)
								: ('used_up' as const);
					return {
						lotId: lot.id,
						cardId: lot.cardId,
						last4: card.last4,
						kind: lot.kind,
						fromName: card.fromName || card.boughtBy?.name || '',
						orderNumber: lot.source.orderNumber,
						designName: card.designName[locale] || card.designName['en'] || '',
						textTone: card.textTone,
						wordsSide: card.wordsSide,
						sizes: sizes.get(`${card.designId}:${card.designVersion}`) ?? [],
						amountINR: lot.amountINR,
						leftINR: lot.leftINR,
						addedOn: lot.addedOn,
						expiresOn: lot.expiresOn,
						graceDays: lot.why.rule === 'grace' ? lot.why.days : null,
						state,
						usedUpOn: state === 'used_up' ? (usedUpOn.get(lot.id) ?? null) : null,
					};
				})
				.sort(
					(a, b) =>
						Number(b.state === 'active') - Number(a.state === 'active') ||
						a.expiresOn.localeCompare(b.expiresOn),
				),
		};
	}

	async statement(customerId: string, query: GiftCardStatementQuery): Promise<GiftCardStatement> {
		const page = await this.cards.entriesOfCustomer(customerId, {
			...(query.cardId ? { cardId: query.cardId } : {}),
			page: query.page,
			pageSize: query.pageSize,
		});
		return { entries: page.items, total: page.total, page: query.page, pageSize: query.pageSize };
	}

	/* ------------------------------------------------------------------ the admin */

	async list(query: AdminGiftCardListQuery, now = new Date()): Promise<AdminGiftCardList> {
		const today = istDay(now);
		const soonUntil = addDays(today, 30);
		const monthStart = `${today.slice(0, 8)}01`;
		// "Lapsed this year" counts from the first day of the books year, which starts in the company's own month.
		const fyStart = financialYearOfDay(today, yearStartMonthOf((await this.company?.getProfile()) ?? null)).from;
		const [page, counts, sums, expiring, outstandingPaise, ledgerINR] = await Promise.all([
			this.cards.listCards({ ...query, today, soonUntil }),
			this.cards.countCards({ today, soonUntil }),
			this.cards.tileSums({
				lapsed: new Date(Date.parse(`${fyStart}T00:00:00+05:30`)).toISOString(),
				sold: new Date(Date.parse(`${monthStart}T00:00:00+05:30`)).toISOString(),
			}),
			this.cards.expiringBetween(today, soonUntil),
			this.cards.outstandingPaiseBefore(now.toISOString()),
			this.ledgerBalance(today),
		]);
		const outstandingCards = counts.not_added + counts.active;
		const heldBy = await this.holdersNow(page.items);
		return {
			tiles: {
				outstandingINR: rupees(outstandingPaise),
				outstandingCards,
				ledgerINR,
				expiringINR: rupees(expiring.paise),
				expiringCards: expiring.cards,
				lapsedThisYearINR: rupees(sums.lapsedPaise),
				soldThisMonthINR: rupees(sums.soldPaise),
				soldThisMonthCards: sums.soldCards,
				promotionalThisMonth: sums.promotionalCards,
			},
			counts,
			rows: page.items.map((card) => ({
				id: card.id,
				last4: card.last4,
				kind: card.kind,
				status: card.status,
				amountINR: card.amountINR,
				leftINR: card.leftINR,
				expiresOn: card.expiresOn,
				nextExpiresOn: card.nextExpiresOn,
				boughtBy: card.boughtBy,
				heldBy: heldBy(card),
				promo: card.promo,
				orderNumber: card.orderNumber,
				expiringSoon: card.status === 'active' && !!card.nextExpiresOn && card.nextExpiresOn <= soonUntil,
			})),
			total: page.total,
			page: query.page,
			pageSize: query.pageSize,
		};
	}

	/** Who holds these cards, by the name their account has now; a deleted account's card keeps the name it was added under. */
	private async holdersNow(cards: readonly GiftCard[]): Promise<(card: GiftCard) => GiftCard['heldBy']> {
		const ids = [...new Set(cards.flatMap((card) => card.heldBy?.customerId ?? []))];
		const accounts = ids.length ? await this.customers.findManyByIds(ids) : [];
		const names = new Map<string | null, string | undefined>(
			accounts.map(({ id, displayName }) => [id, displayName]),
		);
		return ({ heldBy }) => heldBy && { ...heldBy, name: names.get(heldBy.customerId) ?? heldBy.name };
	}

	/** The Gift cards outstanding ledger's balance today (credit as positive); null before the books have one. */
	private async ledgerBalance(today: string): Promise<number | null> {
		const chart = await this.ledger.chart().catch(() => null);
		const ledger = chart?.ledgers.find((l) => rolesOf(l).includes('gift_cards_outstanding'));
		if (!ledger) return null;
		const balances = await this.journal.balancesAt(today, EVERY_PLACE);
		// A credit balance is money owed; `0 -` keeps an empty ledger at 0, never -0.
		return rupees(0 - (balances[ledger.id] ?? 0));
	}

	async detail(id: string, now = new Date()): Promise<AdminGiftCardDetail> {
		const today = istDay(now);
		const card = await this.card(id);
		const [lots, entries, designs] = await Promise.all([
			this.cards.lotsOfCard(id),
			this.cards.entriesOfCard(id),
			card.designId ? this.catalogue.listDesigns() : Promise.resolve([]),
		]);
		const design = designs.find((candidate) => candidate.id === card.designId);
		const art = [design?.art, ...(design?.history ?? [])].find((a) => a?.version === card.designVersion);
		const own = lots.find((lot) => lot.kind !== 'refund');
		const heldBy = await this.holdersNow([card]);
		return {
			card: { ...card, heldBy: heldBy(card) },
			lots,
			entries: [...entries].reverse(),
			sizes: art?.sizes ?? [],
			remindOn: own ? reminderDays(own.expiresOn) : [],
			can: {
				resend: mayBeSent(card),
				block: !card.blocked && !card.refundedAt && lots.some((lot) => spendable(lot, today)),
				refundToBuyer: buyerRefundAllowed(card, now),
			},
		};
	}

	/** Products › Gift card: cards sold per occasion. */
	soldByOccasion(): Promise<Record<string, number>> {
		return this.cards.soldByOccasion();
	}

	async card(id: string, context?: TransactionContext): Promise<GiftCard> {
		const card = await this.cards.getCard(id, context);
		if (!card) throw new NotFoundException(codedRefusal('gift_card_not_found', 'No such gift card', 'id'));
		return card;
	}

	/**
	 * Resend to holder: the recipient again while nobody has added it, else the holder by email. Who asked for it is saved
	 * first, with the message still to go; then it goes, once for the press.
	 */
	async resend(id: string, actor: Actor, now = new Date()): Promise<GiftCard> {
		const messageId = `gift_card:${randomUUID()}`;
		const asked = await this.cardToResend(id);
		if (!(await this.delivery(asked, holderOr(asked)))?.email) throw notSent();
		await addingOnce(
			this.tx,
			'giftCardMessage',
			async (context) => {
				const { last4 } = await this.cardToResend(id, context);
				await this.log.append(actor.id, 'giftCard.resend', 'giftCard', id, [], { last4 }, context);
				await this.waiting.keep({ id: messageId, kind: 'gift_card', recordId: id, about: { last4 } }, context);
			},
			() => ({ id: messageId }),
		);
		return this.resent(id, messageId, now);
	}

	/**
	 * Sends a card that was asked for again. The same press again comes here too: its key in the message outbox sends it
	 * once.
	 */
	async resent(id: string, messageId: string, now = new Date()): Promise<GiftCard> {
		const card = await this.cardToResend(id);
		const sent = await this.send(card, now, holderOr(card), messageId);
		await this.waiting.done(messageId);
		if (!sent) throw notSent();
		return this.card(id);
	}

	/** A card a stopped server left behind: nothing goes once it was stopped or paid back. */
	private async sendLate({ id, recordId }: WaitingMessage): Promise<WaitingMessageOutcome> {
		const card = await this.cards.getCard(recordId);
		if (card && mayBeSent(card)) await this.send(card, new Date(), holderOr(card), id);
		return 'done';
	}

	private async cardToResend(id: string, context?: TransactionContext): Promise<GiftCard> {
		const card = await this.card(id, context);
		if (!mayBeSent(card))
			throw new ConflictException(codedRefusal('gift_card_cannot_resend', 'This card can’t be sent', 'id'));
		return card;
	}

	/**
	 * Block (lost or misused): stopped at once; what is left still lapses on its day. Only the stop is written, and only
	 * while the card isn't stopped or refunded: a second block is refused, and a claim or a spend that got there first
	 * stays as it is.
	 */
	async block(id: string, reason: string, actor: Actor, now = new Date()): Promise<GiftCard> {
		await this.card(id);
		const at = now.toISOString();
		const blocked = await this.tx.withTransaction(async (context) => {
			const card = await this.cards.stopCard(id, { at, by: actor.id, reason }, context);
			if (!card)
				throw new ConflictException(
					codedRefusal('gift_card_already_stopped', 'This card is already stopped', 'id'),
				);
			const saved = await this.refresh(id, istDay(now), context);
			await this.entry(
				{
					cardId: id,
					last4: card.last4,
					lotId: null,
					customerId: card.heldBy?.customerId ?? null,
					kind: 'blocked',
					promotional: card.kind === 'promotional',
					amountINR: 0,
					cardBalanceINR: saved.leftINR,
					balanceINR: card.heldBy?.customerId
						? await this.balanceOf(card.heldBy.customerId, istDay(now), context)
						: 0,
					orderId: card.orderId,
					orderNumber: card.orderNumber,
					document: null,
					note: reason,
					by: actor.id,
					key: `card:${id}:blocked`,
					at,
				},
				context,
			);
			await this.log.append(
				actor.id,
				'giftCard.block',
				'giftCard',
				id,
				[],
				{ last4: saved.last4, reason },
				context,
			);
			return saved;
		});
		return blocked;
	}

	/**
	 * A sold card's sale undone: the card is refunded (its lot emptied, its sale journal undone) and the order no longer
	 * counts it; the caller pays the money back. Two rules, each the caller's reason (`why`):
	 * - `buyer_asked` (decision 3 (a)): the buyer wants the money back on a live order: until the card goes and for 7 days
	 *   after, while nobody has added it (`buyerRefundAllowed`). An order of gift cards alone with nothing left to send
	 *   ends in the same step (`ended`).
	 * - `order_cancelled` (A-74, lead's decision of 23 Dec 2026): the card's order is being cancelled: any card nobody
	 *   has added or spent, whatever its age (`giftCardUndoneOnCancel`); a card added or spent stays with its holder.
	 * The card is read in the caller's transaction, so the rule is judged on the card as that transaction sees it.
	 */
	async undoSale(
		id: string,
		actor: Actor,
		context: TransactionContext,
		now: Date,
		why: 'buyer_asked' | 'order_cancelled' = 'buyer_asked',
	): Promise<GiftCard> {
		const card = await this.card(id, context);
		const at = now.toISOString();
		const allowed = why === 'order_cancelled' ? giftCardUndoneOnCancel(card) : buyerRefundAllowed(card, now);
		// The mark is written only while nobody has added the card: added since it was read, it is refused the same way.
		if (!allowed || !(await this.cards.markCardRefunded(id, at, context)))
			throw new ConflictException(
				why === 'order_cancelled'
					? codedRefusal(
							'gift_card_kept_on_cancel',
							'Someone has added or spent this card: it stays with its holder',
							'id',
						)
					: codedRefusal(
							'gift_card_refund_not_allowed',
							'Only within 7 days of the card going out, before anyone adds it',
							'id',
						),
			);
		const [lot] = await this.cards.lotsOfCard(id, context);
		await this.cards.takeFromLot((lot as GiftCardLot).id, paise((lot as GiftCardLot).leftINR), context);
		const saved = await this.refresh(id, istDay(now), context);
		const voucher = await this.books.giftCardSaleUndone(
			{ id, last4: card.last4, amountINR: card.amountINR, orderNumber: card.orderNumber ?? '' },
			null,
			{ id: await this.outstandingLedger() },
			context,
		);
		await this.entry(
			{
				cardId: id,
				last4: card.last4,
				lotId: (lot as GiftCardLot).id,
				customerId: null,
				kind: 'refunded_to_buyer',
				amountINR: card.amountINR,
				cardBalanceINR: 0,
				balanceINR: 0,
				orderId: card.orderId,
				orderNumber: card.orderNumber,
				document: voucher ? { type: 'journalVoucher', id: voucher.id, number: voucher.number } : null,
				voucherNumber: voucher?.number ?? null,
				party: card.boughtBy?.name ?? null,
				...(why === 'order_cancelled' ? { note: 'Order cancelled' } : {}),
				by: actor.id,
				key: `card:${id}:refunded_to_buyer`,
				at,
			},
			context,
		);
		const order = (await this.orders.findById(card.orderId as string)) as Order;
		const next: Order = {
			...order,
			giftCards: giftCardLines(order).map((line) => (line.cardId === id ? { ...line, refundedAt: at } : line)),
		};
		const ended = why === 'buyer_asked' ? await this.ended(next, now, context) : null;
		await this.orders.update(ended ?? next, order.revision, context);
		await this.log.append(actor.id, 'giftCard.refund_to_buyer', 'giftCard', id, [], { last4: card.last4, why });
		return saved;
	}

	/**
	 * Decision 5: a promotional card, only for people with "Issue promotional gift cards", logged with its reason. A
	 * discount when used: nothing is booked now. The code is shown this once. Its last day is today or later, whoever
	 * issues it.
	 */
	async issuePromotional(
		write: PromotionalGiftCardWrite,
		actor: Actor,
		now = new Date(),
	): Promise<PromotionalGiftCardIssued> {
		const today = istDay(now);
		await checkDay(this.dates, 'giftCard.expiresOn', write.expiresOn, undefined, { now });
		const holder = write.customerId ? await this.customers.findById(write.customerId) : null;
		if (write.customerId && !holder)
			throw new NotFoundException(codedRefusal('customer_not_found', 'No such customer', 'customerId'));
		const code = this.codes.newCode();
		const id = `gc_${randomUUID()}`;
		const at = now.toISOString();
		const issuedByName = actor.name ?? (actor.id ? await this.log.nameOf(actor.id) : '');
		const card: GiftCard = {
			id,
			last4: code.slice(-4),
			kind: 'promotional',
			status: holder ? 'active' : 'not_added',
			amountINR: write.amountINR,
			currency: 'INR',
			amount: write.amountINR,
			designId: null,
			occasionId: null,
			designVersion: 0,
			designName: {},
			textTone: 'light',
			wordsSide: 'left',
			orderId: null,
			orderNumber: null,
			lineId: null,
			boughtBy: null,
			promo: { reason: write.reason, issuedBy: actor.id, issuedByName },
			delivery: 'self',
			recipientName: write.recipientName || holder?.displayName || '',
			recipientEmail: null,
			recipientMobile: null,
			message: '',
			fromName: '',
			sendAt: null,
			sentAt: null,
			heldBy: holder ? { customerId: holder.id, name: holder.displayName ?? '' } : null,
			addedAt: holder ? at : null,
			soldOn: today,
			expiresOn: write.expiresOn,
			nextExpiresOn: write.expiresOn,
			leftINR: write.amountINR,
			blocked: null,
			refundedAt: null,
			createdAt: at,
			updatedAt: at,
		};
		const issue = async (context: TransactionContext) => {
			await this.cards.insertCard(
				card,
				{ codeHash: this.codes.hash(code), codeSealed: this.codes.seal(code) },
				context,
			);
			const lotId = `gcl_${randomUUID()}`;
			await this.cards.insertLot(
				{
					id: lotId,
					cardId: id,
					customerId: holder?.id ?? null,
					kind: 'promotional',
					amountINR: write.amountINR,
					leftINR: write.amountINR,
					expiresOn: write.expiresOn,
					addedOn: today,
					why: { rule: 'promotional' },
					source: { orderId: null, orderNumber: null, document: null },
					lapsedOn: null,
					reminded: [],
					createdAt: at,
				},
				context,
			);
			await this.entry(
				{
					cardId: id,
					last4: card.last4,
					lotId,
					customerId: holder?.id ?? null,
					kind: 'promo_issued',
					promotional: true,
					amountINR: write.amountINR,
					cardBalanceINR: write.amountINR,
					balanceINR: holder ? await this.balanceOf(holder.id, today, context) : 0,
					orderId: null,
					orderNumber: null,
					document: null,
					note: write.reason,
					party: issuedByName,
					by: actor.id,
					key: `card:${id}:promo_issued`,
					at,
				},
				context,
			);
			await this.log.append(
				actor.id,
				'giftCard.promo_issue',
				'giftCard',
				id,
				[],
				{
					last4: card.last4,
					amountINR: write.amountINR,
					reason: write.reason,
					customerId: write.customerId,
				},
				context,
			);
			return this.refresh(id, today, context);
		};
		const saved = await addingOnce(this.tx, 'giftCard', issue, ({ last4 }) => ({ id, number: last4 }));
		return { card: saved, code };
	}

	/**
	 * A promotional card that was issued, as it is now: the second answer to the save that issued it. Its code goes with
	 * it, as the first answer, which had it, may never have arrived; only whoever issued the card can ask with that
	 * save's own key.
	 */
	async promotional(id: string): Promise<PromotionalGiftCardIssued> {
		const card = await this.card(id);
		const sealed = await this.cards.sealedCode(id);
		return { card, code: (sealed && this.codes.unseal(sealed)) || '' };
	}

	/* ------------------------------------------------------------------ the daily round */

	/**
	 * Every few minutes: cards for orders paid elsewhere are issued, cards whose day has come (8 am IST) are sent, lots
	 * past their last day lapse into income (one journal per day, in one step), reminders go out 30 and 7 days before,
	 * and chips that passed their date are brought up to date. Every step is safe to repeat.
	 */
	async sweep(now = new Date()): Promise<{ issued: number; sent: number; lapsed: number; reminded: number }> {
		const today = istDay(now);
		let issued = 0;
		for (const order of (await this.orders.listGiftCardsToIssue?.(50)) ?? [])
			issued += (await this.issueForOrder(order.id, now)).length;
		let sent = 0;
		for (const card of await this.cards.dueToSend(now.toISOString(), 50)) if (await this.send(card, now)) sent += 1;
		await this.closeOrders(now);
		const lapsed = await this.lapse(today);
		const reminded = await this.remind(today);
		for (const card of await this.cards.staleStatuses(today, 200)) await this.refresh(card.id, today);
		return { issued, sent, lapsed, reminded };
	}

	/** Placed orders of gift cards alone whose last card has gone but that weren't closed then (the server stopped). */
	private async closeOrders(now: Date): Promise<void> {
		let after: string | null = null;
		do {
			const placed: Order[] = (await this.orders.listGiftCardOrdersPlaced?.(ORDER_PAGE, after)) ?? [];
			for (const order of placed) if (await this.ended(order, now)) await this.closeOrder(order.id, now);
			after = placed.length === ORDER_PAGE ? (placed.at(-1) as Order).id : null;
		} while (after);
	}

	/** The key of a lot's next "expired" line: a lot that was given money back after it lapsed lapses again. */
	private async lapseKey(lotId: string, context: TransactionContext): Promise<string> {
		const first = `lot:${lotId}:expired`;
		let key = first;
		for (let more = 2; await this.cards.findEntryByKey(key, context); more += 1) key = `${first}:${more}`;
		return key;
	}

	/** Lots past their last day: emptied into Gift cards lapsed, one step per last day with its journal. */
	private async lapse(today: string): Promise<number> {
		const due = await this.cards.lapseDue(today, 500);
		const days = [...new Set(due.map((lot) => lot.expiresOn))].sort();
		let count = 0;
		for (const day of days) {
			const lots = due.filter((lot) => lot.expiresOn === day);
			count += await this.tx.withTransaction(async (context) => {
				let gone = 0;
				let owed = 0;
				for (const lot of lots) {
					const taken = await this.cards.lapseLot(lot.id, day, context);
					if (!taken) continue;
					gone += 1;
					if (lot.kind !== 'promotional') owed += taken;
					const card = await this.refresh(lot.cardId, today, context);
					await this.entry(
						{
							cardId: lot.cardId,
							last4: card.last4,
							lotId: lot.id,
							customerId: lot.customerId,
							kind: 'expired',
							promotional: lot.kind === 'promotional',
							amountINR: rupees(taken),
							cardBalanceINR: card.leftINR,
							balanceINR: lot.customerId ? await this.balanceOf(lot.customerId, today, context) : 0,
							orderId: lot.source.orderId,
							orderNumber: lot.source.orderNumber,
							document: null,
							key: await this.lapseKey(lot.id, context),
							at: lastMomentOf(day),
						},
						context,
					);
				}
				if (owed > 0)
					await this.books.giftCardsLapsed(day, owed, { id: await this.outstandingLedger() }, context);
				return gone;
			});
		}
		return count;
	}

	/**
	 * The 30- and 7-day reminders due today or missed before, by email to the holder and by SMS to their mobile; every
	 * lot due, a page at a time. One that went is marked. One that could not go keeps the day and the reason, and is
	 * tried again the next day, so an address added or a switch turned on in time still gets it.
	 */
	private async remind(today: string): Promise<number> {
		let count = 0;
		for (const round of reminderRounds(today)) {
			let after: GiftCardLot | null = null;
			do {
				const lots: GiftCardLot[] = await this.cards.remindable(round, today, REMIND_PAGE, after);
				for (const lot of lots) if (await this.remindOne(lot, today)) count += 1;
				after = lots.length === REMIND_PAGE ? (lots.at(-1) as GiftCardLot) : null;
			} while (after);
		}
		return count;
	}

	/** One lot's reminder; true when it went. */
	private async remindOne(lot: GiftCardLot, today: string): Promise<boolean> {
		const card = await this.cards.getCard(lot.cardId);
		if (!card || card.blocked || !this.notices) return false;
		const round = reminderDue(lot, today, card.addedAt);
		if (round === null) return false;
		// A reminder is due only for a lot on an account (`reminderDue`), so it has its holder's id.
		const holder = await this.customers.findById(lot.customerId as string);
		if (!holder) return false;
		const result = await this.notices.remind(card, lot, holder, { round, days: daysBetween(today, lot.expiresOn) });
		if (result === 'sent') await this.cards.markReminded(lot.id, round);
		else await this.cards.holdReminder(lot.id, { days: round, on: today, reason: result });
		return result === 'sent';
	}
}
