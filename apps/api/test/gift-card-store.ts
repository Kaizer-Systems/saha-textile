import type {
	AdminGiftCardFilter,
	GiftCard,
	GiftCardEntry,
	GiftCardLot,
	GiftCardReminderStop,
	Order,
	OrderGiftCard,
	OrderPayment,
} from '@saha-textile/contracts';
import { GiftCardSettings } from '@saha-textile/contracts';
import {
	GiftCardLineIssuedError,
	type GiftCardListQuery,
	type GiftCardRepository,
	type GiftCardSecret,
} from '@saha-textile/core-domain';
import { vi } from 'vitest';

import { GiftCardCodes } from '../src/gift-cards/gift-card-codes';
import { GiftCardsService } from '../src/gift-cards/gift-cards.service';
import { dateRulesOver } from './date-rules-memory';
import { waitingMessagesInMemory } from './waiting-messages-copy';

const toPaise = (rupees: number): number => Math.round(rupees * 100);

/**
 * Gift cards in memory for the API's tests: the same rules as the Mongo store (a lot's money moves only when it holds
 * it; a card reads the sum of its lots; one entry per key).
 */
export class MemoryGiftCards implements GiftCardRepository {
	readonly cards = new Map<string, { card: GiftCard; secret: GiftCardSecret }>();
	readonly lots = new Map<string, GiftCardLot>();
	readonly entries: GiftCardEntry[] = [];
	readonly wrong: { customerId: string; at: string }[] = [];

	private read(card: GiftCard): GiftCard {
		const left = [...this.lots.values()]
			.filter((lot) => lot.cardId === card.id)
			.reduce((sum, lot) => sum + toPaise(lot.leftINR), 0);
		return { ...card, leftINR: left / 100 };
	}

	async insertCard(card: GiftCard, secret: GiftCardSecret): Promise<GiftCard> {
		if ([...this.cards.values()].some((row) => row.secret.codeHash === secret.codeHash)) throw new Error('E11000');
		// One live sold card per order line, as the Mongo store's key (MC-11).
		const live = (other: GiftCard) => other.kind === 'sold' && !other.blocked && !other.refundedAt;
		if (
			live(card) &&
			[...this.cards.values()].some(
				(row) => live(row.card) && row.card.orderId === card.orderId && row.card.lineId === card.lineId,
			)
		)
			throw new GiftCardLineIssuedError(card.orderId as string, card.lineId as string);
		this.cards.set(card.id, { card: { ...card, leftINR: 0 }, secret });
		return { ...card, leftINR: 0 };
	}
	async getCard(id: string): Promise<GiftCard | null> {
		const row = this.cards.get(id);
		return row ? this.read(row.card) : null;
	}
	async findByCodeHash(hash: string): Promise<GiftCard | null> {
		const row = [...this.cards.values()].find((candidate) => candidate.secret.codeHash === hash);
		return row ? this.read(row.card) : null;
	}
	async saveCard(card: GiftCard): Promise<GiftCard> {
		const row = this.cards.get(card.id);
		if (!row) throw new Error('gift_card_not_found');
		row.card = card;
		return this.read(card);
	}
	async stopCard(id: string, blocked: NonNullable<GiftCard['blocked']>): Promise<GiftCard | null> {
		const card = this.cards.get(id)?.card;
		if (!card || card.blocked || card.refundedAt) return null;
		return this.saveCard({ ...card, blocked, updatedAt: blocked.at });
	}
	async markCardSent(id: string, at: string): Promise<void> {
		const card = this.cards.get(id)?.card;
		if (card && !card.sentAt) await this.saveCard({ ...card, sentAt: at, updatedAt: at });
	}
	async markCardRefunded(id: string, at: string): Promise<boolean> {
		const card = this.cards.get(id)?.card;
		if (!card || card.heldBy || card.refundedAt) return false;
		await this.saveCard({ ...card, refundedAt: at, updatedAt: at });
		return true;
	}
	async saveCardState(
		id: string,
		state: Pick<GiftCard, 'status' | 'nextExpiresOn' | 'updatedAt'>,
	): Promise<GiftCard> {
		return this.saveCard({ ...(this.cards.get(id)?.card as GiftCard), ...state });
	}
	async sealedCode(id: string): Promise<string | null> {
		return this.cards.get(id)?.secret.codeSealed ?? null;
	}
	private all(): GiftCard[] {
		return [...this.cards.values()].map((row) => this.read(row.card));
	}
	async listCards(query: GiftCardListQuery): Promise<{ items: GiftCard[]; total: number }> {
		const items = this.all().filter((card) => query.filter === 'all' || card.status === query.filter);
		return { items, total: items.length };
	}
	async countCards(): Promise<Record<AdminGiftCardFilter, number>> {
		const count = (status: string) => this.all().filter((card) => card.status === status).length;
		return {
			all: this.cards.size,
			not_added: count('not_added') + count('scheduled'),
			active: count('active'),
			expiring_soon: 0,
			used_up: count('used_up'),
			expired: count('expired'),
			blocked: count('blocked'),
		};
	}
	async cardsForOrder(orderId: string): Promise<GiftCard[]> {
		return this.all().filter((card) => card.orderId === orderId);
	}
	async cardsHeldBy(customerId: string): Promise<GiftCard[]> {
		return this.all().filter((card) => card.heldBy?.customerId === customerId);
	}
	async dueToSend(now: string): Promise<GiftCard[]> {
		return this.all().filter(
			(card) =>
				card.kind === 'sold' &&
				card.delivery === 'send' &&
				!!card.recipientEmail &&
				!card.sentAt &&
				!card.refundedAt &&
				!card.blocked &&
				(!card.sendAt || card.sendAt <= now),
		);
	}
	async staleStatuses(today: string): Promise<GiftCard[]> {
		return this.all().filter(
			(card) =>
				['active', 'not_added', 'scheduled'].includes(card.status) &&
				card.nextExpiresOn !== null &&
				card.nextExpiresOn < today,
		);
	}
	async insertLot(lot: GiftCardLot): Promise<GiftCardLot> {
		this.lots.set(lot.id, { ...lot });
		return lot;
	}
	async getLot(id: string): Promise<GiftCardLot | null> {
		return this.lots.get(id) ?? null;
	}
	async lotsOfCard(cardId: string): Promise<GiftCardLot[]> {
		return [...this.lots.values()].filter((lot) => lot.cardId === cardId).map((lot) => ({ ...lot }));
	}
	async lotsOfCustomer(customerId: string): Promise<GiftCardLot[]> {
		return [...this.lots.values()].filter((lot) => lot.customerId === customerId).map((lot) => ({ ...lot }));
	}
	async takeFromLot(lotId: string, paise: number): Promise<boolean> {
		const lot = this.lots.get(lotId);
		if (!lot || toPaise(lot.leftINR) < paise) return false;
		lot.leftINR = (toPaise(lot.leftINR) - paise) / 100;
		return true;
	}
	async giveToLot(lotId: string, paise: number): Promise<void> {
		const lot = this.lots.get(lotId) as GiftCardLot;
		lot.leftINR = (toPaise(lot.leftINR) + paise) / 100;
	}
	async assignLots(cardId: string, customerId: string): Promise<void> {
		for (const lot of this.lots.values()) if (lot.cardId === cardId) lot.customerId = customerId;
	}
	async lapseLot(lotId: string, day: string): Promise<number> {
		const lot = this.lots.get(lotId) as GiftCardLot;
		const paise = toPaise(lot.leftINR);
		if (!paise) return 0;
		lot.leftINR = 0;
		lot.lapsedOn = day;
		return paise;
	}
	async markReminded(lotId: string, days: number): Promise<void> {
		const lot = this.lots.get(lotId) as GiftCardLot;
		lot.reminded = [...new Set([...lot.reminded, days])];
		lot.reminderHeld = null;
	}
	async holdReminder(lotId: string, held: NonNullable<GiftCardLot['reminderHeld']>): Promise<void> {
		(this.lots.get(lotId) as GiftCardLot).reminderHeld = held;
	}
	async lapseDue(today: string): Promise<GiftCardLot[]> {
		return [...this.lots.values()].filter((lot) => toPaise(lot.leftINR) > 0 && lot.expiresOn < today);
	}
	async remindable(
		round: { days: number; from: string; to: string },
		today: string,
		limit: number,
		after: Pick<GiftCardLot, 'id' | 'expiresOn'> | null,
	): Promise<GiftCardLot[]> {
		const place = (lot: Pick<GiftCardLot, 'id' | 'expiresOn'>) => `${lot.expiresOn} ${lot.id}`;
		return [...this.lots.values()]
			.filter(
				(lot) =>
					lot.customerId &&
					toPaise(lot.leftINR) > 0 &&
					lot.expiresOn >= round.from &&
					lot.expiresOn <= round.to &&
					!lot.reminded.includes(round.days) &&
					lot.reminderHeld?.on !== today &&
					(!after || place(lot) > place(after)),
			)
			.sort((a, b) => place(a).localeCompare(place(b)))
			.slice(0, limit);
	}
	async findEntryByKey(key: string): Promise<GiftCardEntry | null> {
		return this.entries.find((entry) => entry.key === key) ?? null;
	}
	async insertEntry(entry: GiftCardEntry): Promise<GiftCardEntry> {
		// The database's unique key.
		if (this.entries.some((row) => row.key === entry.key)) throw new Error('duplicate_gift_card_entry');
		this.entries.push(entry);
		return entry;
	}
	async entriesOfCard(cardId: string): Promise<GiftCardEntry[]> {
		return this.entries.filter((entry) => entry.cardId === cardId);
	}
	async entriesOfOrder(orderId: string): Promise<GiftCardEntry[]> {
		return this.entries.filter((entry) => entry.orderId === orderId);
	}
	async entriesOfCustomer(
		customerId: string,
		query: { cardId?: string; page: number; pageSize: number },
	): Promise<{ items: GiftCardEntry[]; total: number }> {
		const items = this.entries.filter(
			(entry) => entry.customerId === customerId && (!query.cardId || entry.cardId === query.cardId),
		);
		return { items: [...items].reverse(), total: items.length };
	}
	async outstandingPaiseBefore(instant: string): Promise<number> {
		return this.entries
			.filter((entry) => !entry.promotional && entry.at < instant)
			.reduce((sum, entry) => sum + toPaise(entry.amountINR), 0);
	}
	async tileSums(): Promise<{ lapsedPaise: number; soldPaise: number; soldCards: number; promotionalCards: number }> {
		const sold = this.entries.filter((entry) => entry.kind === 'sold');
		return {
			lapsedPaise: Math.abs(
				this.entries.filter((e) => e.kind === 'expired').reduce((sum, e) => sum + toPaise(e.amountINR), 0),
			),
			soldPaise: sold.reduce((sum, e) => sum + toPaise(e.amountINR), 0),
			soldCards: sold.length,
			promotionalCards: this.entries.filter((e) => e.kind === 'promo_issued').length,
		};
	}
	async soldByOccasion(): Promise<Record<string, number>> {
		const sold: Record<string, number> = {};
		for (const { card } of this.cards.values())
			if (card.kind === 'sold' && card.occasionId) sold[card.occasionId] = (sold[card.occasionId] ?? 0) + 1;
		return sold;
	}
	async expiringBetween(): Promise<{ paise: number; cards: number }> {
		return { paise: 200_000, cards: 1 };
	}
	async wrongCodesSince(customerId: string, since: string): Promise<string[]> {
		return this.wrong.filter((row) => row.customerId === customerId && row.at >= since).map((row) => row.at);
	}
	async addWrongCode(customerId: string, at: string): Promise<void> {
		this.wrong.push({ customerId, at });
	}
}

export const CODE_CONFIG = {
	cookies: { csrfSecret: 'gift-card-test-secret-0123456789abcdefghijklmnopqrstuvwxyz' },
	jwt: { refreshSecret: 'refresh' },
} as never;

export const orderCard = (over: Partial<OrderGiftCard> = {}): OrderGiftCard => ({
	lineId: 'line_gc1',
	designId: 'gcd_1',
	occasionId: 'gco_1',
	designVersion: 1,
	designName: { en: 'Durga Puja', bn: 'দুর্গাপূজা' },
	textTone: 'light',
	wordsSide: 'left',
	amountINR: 5_000,
	currency: 'INR',
	amount: 5_000,
	delivery: 'send',
	recipientName: 'Riya',
	recipientEmail: 'riya@example.com',
	recipientMobile: '+919000000001',
	message: 'Shubho Bijoya!',
	fromName: 'Ananya',
	sendAt: null,
	cardId: null,
	issuedAt: null,
	refundedAt: null,
	...over,
});

export const giftOrder = (over: Partial<Order> = {}): Order =>
	({
		id: 'ord_1',
		orderNumber: 'ST-2612-000001',
		userId: 'cus_buyer',
		currency: 'INR',
		locale: 'en',
		lines: [],
		subtotalINR: 0,
		subtotalPaid: 0,
		promotionsApplied: [],
		totalINR: 5_000,
		totalPaid: 5_000,
		status: 'placed',
		statusTimeline: [],
		channel: 'shop',
		createdBy: null,
		buyer: {
			kind: 'person',
			customerId: 'cus_buyer',
			businessId: null,
			name: 'Ananya Das',
			email: 'ananya@example.com',
			mobile: null,
		},
		coupons: [],
		giftCards: [orderCard()],
		paymentStatus: 'paid',
		history: [],
		packTicks: [],
		parcelState: null,
		revision: 1,
		...over,
	}) as Order;

/** The service with every edge faked; each fake is returned for the test to read or steer. */
export function giftCardHarness(
	options: {
		orders?: Order[];
		notices?: boolean;
		queue?: boolean;
		chart?: 'gift' | 'none' | 'fails';
		issueSweep?: boolean;
	} = {},
) {
	const store = new MemoryGiftCards();
	const orders = new Map((options.orders ?? [giftOrder()]).map((order) => [order.id, order]));
	// The issue claims (MC-11): one issuer per order until its claim ends or is given back.
	const claims = new Map<string, string>();
	const orderRepo = {
		claimGiftCardIssue: vi.fn(async (id: string, until: string, now: string) => {
			const held = claims.get(id);
			if (held && held > now) return false;
			claims.set(id, until);
			return true;
		}),
		releaseGiftCardIssue: vi.fn(async (id: string, until: string) => {
			if (claims.get(id) === until) claims.delete(id);
		}),
		findById: vi.fn(async (id: string) => orders.get(id) ?? null),
		update: vi.fn(async (order: Order, revision: number) => {
			const current = orders.get(order.id) as Order;
			if (current.revision !== revision) throw new Error('order_changed');
			const next = { ...order, revision: revision + 1 };
			orders.set(order.id, next);
			return next;
		}),
		...(options.issueSweep === false
			? {}
			: {
					listGiftCardsToIssue: vi.fn(async () =>
						[...orders.values()].filter((o) => (o.giftCards ?? []).some((c) => !c.cardId && !c.refundedAt)),
					),
					listGiftCardOrdersPlaced: vi.fn(async (limit: number, after: string | null) =>
						[...orders.values()]
							.filter((o) => o.status === 'placed' && !o.lines.length && !!o.giftCards?.length)
							.filter((o) => !after || o.id > after)
							.sort((a, b) => a.id.localeCompare(b.id))
							.slice(0, limit),
					),
				}),
	};
	const payments: OrderPayment[] = [];
	const paymentRepo = {
		save: vi.fn(async (payment: OrderPayment) => {
			const at = payments.findIndex((p) => p.id === payment.id);
			if (at >= 0) payments[at] = payment;
			else payments.push(payment);
			return payment;
		}),
		listByOrder: vi.fn(async (orderId: string) => payments.filter((p) => p.orderId === orderId)),
	};
	const customers = new Map<string, Record<string, unknown>>([
		['cus_buyer', { id: 'cus_buyer', displayName: 'Ananya Das', email: 'ananya@example.com', phone: null }],
		['cus_1', { id: 'cus_1', displayName: 'Priya Sharma', email: 'priya@example.com', phone: '+919000000002' }],
		['cus_2', { id: 'cus_2', displayName: 'Meera Sharma', email: null, phone: null }],
	]);
	const books = {
		giftCardSold: vi.fn(async (card: { id: string }) => ({ id: `jv_${card.id}`, number: 'JV/26-27/000001' })),
		giftCardSaleUndone: vi.fn(async (card: { id: string }) => ({
			id: `jvu_${card.id}`,
			number: 'JV/26-27/000002',
		})),
		giftCardsLapsed: vi.fn(async () => ({ id: 'jvl', number: 'JV/26-27/000003' })),
		paymentReceived: vi.fn(async () => null),
		paymentUndone: vi.fn(async () => null),
	};
	const ledgerRows =
		options.chart === 'none' ? [] : [{ id: 'led_gc', systemKey: null, roles: ['gift_cards_outstanding'] }];
	const ledger = {
		ensureRoleLedger: vi.fn(async () => 'led_gc'),
		chart: vi.fn(async () => {
			if (options.chart === 'fails') throw new Error('books_not_set_up');
			return { ledgers: ledgerRows };
		}),
	};
	const designs = [
		{
			id: 'gcd_1',
			occasionId: 'gco_1',
			name: {},
			textTone: 'light',
			wordsSide: 'left',
			live: true,
			position: 0,
			art: {
				version: 2,
				assetId: 'a',
				masterKey: 'm2',
				width: 2048,
				height: 1292,
				sizes: [{ width: 512, format: 'webp', url: 'https://cdn/2.webp', key: 'k2' }],
				at: 'x',
				by: null,
			},
			history: [
				{
					version: 1,
					assetId: 'a',
					masterKey: 'm1',
					width: 2048,
					height: 1292,
					sizes: [{ width: 512, format: 'webp', url: 'https://cdn/1.webp', key: 'k1' }],
					at: 'x',
					by: null,
				},
			],
		},
	];
	const catalogue = {
		settings: vi.fn(async () => GiftCardSettings.parse({})),
		listDesigns: vi.fn(async () => designs),
	};
	const notices = {
		sendCard: vi.fn(async () => true),
		remind: vi.fn(async (): Promise<'sent' | GiftCardReminderStop> => 'sent'),
	};
	const queue = { schedule: vi.fn(async () => undefined) };
	const log = { append: vi.fn(async () => undefined), nameOf: vi.fn(async () => 'Owner Name') };
	const journal = { balancesAt: vi.fn(async (): Promise<Record<string, number>> => ({ led_gc: -500_000 })) };
	const codes = new GiftCardCodes(CODE_CONFIG);
	const waiting = waitingMessagesInMemory();
	const service = new GiftCardsService(
		store,
		{ withTransaction: (fn: (context: unknown) => unknown) => fn({ session: 'tx' }) } as never,
		codes,
		catalogue as never,
		books as never,
		ledger as never,
		{ issue: vi.fn(async () => 'RC/26-27/000009') } as never,
		log as never,
		orderRepo as never,
		paymentRepo as never,
		{
			findById: vi.fn(async (id: string) => customers.get(id) ?? null),
			findManyByIds: vi.fn(async (ids: readonly string[]) => ids.flatMap((id) => customers.get(id) ?? [])),
		} as never,
		journal as never,
		options.notices === false ? null : (notices as never),
		options.queue === false ? null : (queue as never),
		null,
		dateRulesOver(),
		waiting.service,
	);
	return {
		service,
		store,
		orders,
		claims,
		orderRepo,
		payments,
		books,
		ledger,
		catalogue,
		designs,
		notices,
		queue,
		log,
		journal,
		codes,
		customers,
		waiting,
	};
}
