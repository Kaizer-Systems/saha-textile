import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	type OrderWalletEntry,
	type PaymentDispute,
	type WalletDocumentType,
	type WalletEntry,
	type WalletEntryKind,
	type WalletEntryPart,
	type WalletEntryReason,
	type WalletHold,
	type WalletListQuery,
	type WalletMove,
	type WalletView,
} from '@saha-textile/contracts';
import {
	type CreditNoteRepository,
	disputeWalletHolds,
	heldOfEntryINR,
	type OrderPaymentRepository,
	type PaymentDisputeRepository,
	paymentMoneyLeftINR,
	type RefundVoucherRepository,
	roundMoney,
	toPaise,
	type TransactionContext,
	type WalletRepository,
	walletKey,
} from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

import {
	CREDIT_NOTE_REPOSITORY,
	ORDER_PAYMENT_REPOSITORY,
	PAYMENT_DISPUTE_REPOSITORY,
	REFUND_VOUCHER_REPOSITORY,
	WALLET_REPOSITORY,
} from '../infra/tokens';

/** One move on a customer's wallet, from the document that causes it. */
export interface WalletMoveInput {
	customerId: string;
	kind: WalletEntryKind;
	/** Positive rupees; the kind decides whether they go in or out. */
	amountINR: number;
	order: { id: string; number: string };
	document: { type: WalletDocumentType; id: string; number: string | null };
	/** The payments a refund came from, each with its part (`WalletEntry.from`); an undone refund takes the refund's own. */
	from?: WalletEntryPart[];
	note?: string;
	by: string | null;
	/**
	 * B7-ED5: the same document's move again after an undo (a credit note refunded, its refund reversed, refunded again):
	 * the count of undos so far, so the move isn't taken for the first one. Left out: the first.
	 */
	generation?: number;
}

/** A refund voucher's reason in the shopper's words (wallet brief W7); the shop's own automatic refunds say nothing more. */
const VOUCHER_REASON: Partial<Record<string, WalletEntryReason>> = {
	order_cancelled: 'cancelled',
	line_cancelled: 'pieces_cancelled',
};

/** The instant an Indian day starts (IST, UTC+5:30), `plus` days on: a statement period's edges (wallet brief W21). */
function istDayStart(day: string, plus = 0): string {
	return new Date(Date.parse(`${day}T00:00:00+05:30`) + plus * 86_400_000).toISOString();
}

/** How many open disputes the wallet page looks through for holds; disputes are few, this is only a ceiling. */
const OPEN_DISPUTES_SCANNED = 500;

const OUT: ReadonlySet<WalletEntryKind> = new Set(['spent', 'refund_undone', 'paid_in_paypal', 'taken_back_dispute']);

/**
 * The moves that change what the open disputes of their order hold: refunded money in, and out again. A lost dispute's
 * `taken_back_dispute` isn't one: the closing case lets go of its own hold and puts the others right (`settleHolds`).
 */
const HOLDS_FOLLOW: ReadonlySet<WalletEntryKind> = new Set(['refund', 'refund_undone', 'paid_in_paypal']);

/** The key of a document's move, the same for a retry; a move made again after an undo carries the count of undos. */
function keyOf(document: WalletMoveInput['document'], kind: WalletEntryKind, generation = 0): string {
	const base = walletKey(document.type, document.id, kind);
	return generation ? `${base}~${generation}` : base;
}

/** An entry as a screen gets it: which payments' money it is stays with the server. */
function shown<Entry extends WalletEntry>({ from: _from, ...entry }: Entry): Omit<Entry, 'from'> {
	return entry;
}

/**
 * The customer wallet (owner, 29 Nov 2026): refunds of PayPal-paid orders in, spends on orders out, each from its own
 * document and in that document's transaction. Applying the same document twice returns the first entry unchanged.
 */
@Injectable()
export class WalletService {
	constructor(
		@Inject(WALLET_REPOSITORY) private readonly wallets: WalletRepository,
		/** W12: the refund vouchers behind an order's entries, for the PayPal share a cancel kept. */
		@Optional()
		@Inject(REFUND_VOUCHER_REPOSITORY)
		private readonly vouchers: Pick<RefundVoucherRepository, 'listForOrder' | 'get'> | null = null,
		/** W7: the credit note behind a refund says whether pieces came back or the parcel was lost. */
		@Optional()
		@Inject(CREDIT_NOTE_REPOSITORY)
		private readonly creditNotes: Pick<CreditNoteRepository, 'get'> | null = null,
		/**
		 * W23: the open disputes, which hold part of a wallet. The app always wires them and the payments below: without one
		 * of them a dispute would hold nothing, so a missing provider stops the start.
		 */
		@Inject(PAYMENT_DISPUTE_REPOSITORY)
		private readonly disputes: Pick<PaymentDisputeRepository, 'listOpen' | 'listForOrder' | 'save'> | null = null,
		/** The payments of a disputed order: a case names part of one, in the payment's own currency. */
		@Inject(ORDER_PAYMENT_REPOSITORY)
		private readonly payments: Pick<OrderPaymentRepository, 'listByOrder'> | null = null,
	) {}

	/**
	 * Moves the balance for a document, once. The one place where refunded money comes in or leaves again (a refund
	 * voucher's or a credit note's refund, by hand or automatic, its undo, a refund recorded from PayPal), so the one where
	 * the open disputes of its order hold it or let it go, in the same step (wallet brief version 2: money from the disputed
	 * payment is held "from the draft until the case closes").
	 */
	async move(input: WalletMoveInput, at: Date, context?: TransactionContext): Promise<WalletEntry> {
		const key = keyOf(input.document, input.kind, input.generation);
		const earlier = await this.wallets.findByKey(key, context);
		if (earlier) return earlier;
		const rupees = roundMoney(Math.abs(input.amountINR));
		const from = input.kind === 'refund_undone' ? await this.refundedFrom(input, context) : input.from;
		const entry: WalletMove = {
			id: `wal_${randomUUID()}`,
			customerId: input.customerId,
			kind: input.kind,
			amountINR: OUT.has(input.kind) ? -rupees : rupees,
			orderId: input.order.id,
			orderNumber: input.order.number,
			document: input.document,
			// Copied value: kept as issued on purpose (`WalletEntry.from`).
			...(from ? { from } : {}),
			note: input.note ?? '',
			key,
			at: at.toISOString(),
			by: input.by,
		};
		const cases = HOLDS_FOLLOW.has(input.kind) ? await this.openCases(input.order.id) : [];
		if (!cases.length) return this.wallets.apply(entry, context);
		const holds = await this.holdsOf(input.customerId, input.order.id, cases, entry, context);
		if (entry.amountINR > 0) {
			const applied = await this.wallets.apply(entry, context);
			await this.keepHolds(input.customerId, cases, holds, context);
			return applied;
		}
		// Money held for this payment leaves with its refund; money held for another one stays, and so does what was spent.
		const free = await this.available(input.customerId, context);
		if (toPaise(rupees) > toPaise(free) + toPaise(await this.heldOf(entry, cases)))
			throw new Error('wallet_balance_short');
		await this.keepHolds(input.customerId, cases, holds, context);
		return this.wallets.apply(entry, context);
	}

	/** The payments a refund came from, for its undo: the refund's own entry names them. */
	private async refundedFrom(
		{ document, generation = 1 }: Pick<WalletMoveInput, 'document' | 'generation'>,
		context?: TransactionContext,
	): Promise<WalletEntryPart[] | undefined> {
		return (await this.wallets.findByKey(keyOf(document, 'refund', generation - 1), context))?.from;
	}

	/** The order's cases that hold money: drafts and open ones, the oldest first. */
	private async openCases(orderId: string): Promise<PaymentDispute[]> {
		const all = (await this.disputes?.listForOrder(orderId)) ?? [];
		return all.filter(({ status }) => status === 'draft' || status === 'open');
	}

	/** Which payment each refund voucher of an order is of: an entry from before 31 Dec 2026 names only its voucher. */
	private async voucherPayments(orderId: string): Promise<ReadonlyMap<string, string>> {
		const vouchers = (await this.vouchers?.listForOrder(orderId)) ?? [];
		return new Map(vouchers.map(({ id, paymentId }) => [id, paymentId]));
	}

	private async heldOf(entry: Parameters<typeof heldOfEntryINR>[0] & { orderId: string }, cases: PaymentDispute[]) {
		return heldOfEntryINR(entry, cases, await this.voucherPayments(entry.orderId));
	}

	/**
	 * What each of an order's cases holds, worked out from the wallet's entries (`next`: as if this entry were already
	 * among them). Never a figure carried on from the last time.
	 */
	private async holdsOf(
		customerId: string,
		orderId: string,
		cases: readonly PaymentDispute[],
		next: WalletMove | null,
		context?: TransactionContext,
	): Promise<number[]> {
		// One after the other: a step's session takes one operation at a time.
		const entries = await this.wallets.entriesInTurn(customerId, context);
		const balance = roundMoney((await this.wallets.balance(customerId, context)) + (next?.amountINR ?? 0));
		const held = await this.wallets.held(customerId, context);
		const payments = await (this.payments as Pick<OrderPaymentRepository, 'listByOrder'>).listByOrder(orderId);
		const vouchers = await this.voucherPayments(orderId);
		const moved = next ? [...entries, { ...next, balanceAfterINR: balance }] : entries;
		return disputeWalletHolds({
			cases,
			payments,
			leftINR: (paymentId) => paymentMoneyLeftINR(moved, { orderId, paymentId }, vouchers),
			// What cases of other orders hold is theirs.
			freeINR: balance - held + cases.reduce((sum, { walletHeldINR }) => sum + walletHeldINR, 0),
		});
	}

	/**
	 * Puts the cases' holds on the wallet and on the cases. Copied value: a case's own figure (`walletHeldINR`) follows
	 * the wallet in the same transaction. `own` is a case its caller saves itself.
	 */
	private async keepHolds(
		customerId: string,
		cases: readonly PaymentDispute[],
		holds: readonly number[],
		context?: TransactionContext,
		own?: string,
	): Promise<void> {
		const changed = cases
			.map((dispute, index) => ({ dispute, holdsINR: holds[index] as number }))
			.filter(({ dispute, holdsINR }) => toPaise(holdsINR) !== toPaise(dispute.walletHeldINR));
		const more = changed.reduce(
			(sum, { dispute, holdsINR }) => sum + toPaise(holdsINR) - toPaise(dispute.walletHeldINR),
			0,
		);
		if (more) await this.wallets.hold(customerId, more / 100, context);
		for (const { dispute, holdsINR } of changed)
			if (dispute.id !== own)
				await (this.disputes as Pick<PaymentDisputeRepository, 'save'>).save(
					{ ...dispute, walletHeldINR: holdsINR, updatedAt: new Date().toISOString() },
					dispute.version,
					context,
				);
	}

	/**
	 * What a case holds of the wallet as it is recorded, confirmed or closed, put on the wallet; its caller saves the figure
	 * with the case. The wallet's turn is taken also when nothing is held, so a refund or a spend at the same moment runs
	 * again and sees the case.
	 */
	async holdFor(customerId: string, dispute: PaymentDispute, context: TransactionContext): Promise<number> {
		await this.wallets.takeTurn(customerId, context);
		const { cases, at } = await this.casesWith(dispute);
		const holds = await this.holdsOf(customerId, dispute.orderId, cases, null, context);
		await this.keepHolds(customerId, cases, holds, context, dispute.id);
		return holds[at] as number;
	}

	/** What a case would hold by the wallet as it is now, for a screen; nothing is written. */
	async heldFor(customerId: string, dispute: PaymentDispute): Promise<number> {
		const { cases, at } = await this.casesWith(dispute);
		return (await this.holdsOf(customerId, dispute.orderId, cases, null))[at] as number;
	}

	/** The order's open cases with this one in its place, a new one last. */
	private async casesWith(dispute: PaymentDispute): Promise<{ cases: PaymentDispute[]; at: number }> {
		const cases = await this.openCases(dispute.orderId);
		const found = cases.findIndex(({ id }) => id === dispute.id);
		const at = found < 0 ? cases.length : found;
		cases[at] = dispute;
		return { cases, at };
	}

	/** Puts the holds of an order's open cases right after one of them closed: what it let go of may be another's. */
	async settleHolds(customerId: string, orderId: string, context: TransactionContext): Promise<void> {
		const cases = await this.openCases(orderId);
		if (!cases.length) return;
		await this.keepHolds(customerId, cases, await this.holdsOf(customerId, orderId, cases, null, context), context);
	}

	balance(customerId: string, context?: TransactionContext): Promise<number> {
		return this.wallets.balance(customerId, context);
	}

	/**
	 * What can be spent: the balance less what an open dispute holds (30 Nov 2026). Read one after the other: inside a
	 * transaction both reads run on its session, which takes one operation at a time (MC-04; a dispute's draft holds
	 * wallet money as its transaction's first work, where two reads at once were refused).
	 */
	async available(customerId: string, context?: TransactionContext): Promise<number> {
		const balance = await this.wallets.balance(customerId, context);
		const held = await this.wallets.held(customerId, context);
		return Math.max(0, roundMoney(balance - held));
	}

	/** What can leave the wallet when this refund is undone: what can be spent, and what a dispute holds of the refund. */
	async availableToUndo(
		customerId: string,
		refund: Pick<WalletMoveInput, 'order' | 'document' | 'amountINR' | 'generation'>,
	): Promise<number> {
		const cases = await this.openCases(refund.order.id);
		const from = await this.refundedFrom(refund);
		const entry = { amountINR: refund.amountINR, document: refund.document, orderId: refund.order.id, from };
		return roundMoney((await this.available(customerId)) + (await this.heldOf(entry, cases)));
	}

	/** Lets go of what a dispute held. */
	async release(customerId: string, amountINR: number, context?: TransactionContext): Promise<void> {
		if (Math.round(amountINR * 100) > 0) await this.wallets.hold(customerId, -amountINR, context);
	}

	async view(customerId: string, query: WalletListQuery): Promise<WalletView> {
		// W21: a period in Indian days runs from the start of `from` to the end of `to`.
		const since = query.from ? istDayStart(query.from) : undefined;
		const before = query.to ? istDayStart(query.to, 1) : undefined;
		const [balanceINR, heldINR, page, holds, openingINR] = await Promise.all([
			this.wallets.balance(customerId),
			this.wallets.held(customerId),
			this.wallets.list(customerId, { page: query.page, pageSize: query.pageSize, since, before }),
			this.holds(customerId),
			since ? this.wallets.balanceBefore(customerId, since) : 0,
		]);
		const entries = await Promise.all(
			page.items.map(async (entry) => ({ ...shown(entry), ...(await this.factsOf(entry)) })),
		);
		return {
			customerId,
			balanceINR,
			heldINR,
			holds,
			entries,
			openingINR,
			total: page.total,
			page: query.page,
			pageSize: query.pageSize,
		};
	}

	/**
	 * W7: why a refund came in, from the voucher or credit note behind it (null for anything else), and whether it came
	 * at the buyer's own request (owner, 7 Dec 2026: the shop says "Refunded to your shop wallet at your request").
	 */
	private async factsOf(entry: WalletEntry): Promise<{ reason: WalletEntryReason | null; atRequest: boolean }> {
		const none = { reason: null, atRequest: false };
		if (entry.kind !== 'refund') return none;
		if (entry.document.type === 'refundVoucher') {
			const voucher = await this.vouchers?.get(entry.document.id);
			return voucher ? { reason: VOUCHER_REASON[voucher.reason] ?? null, atRequest: !!voucher.buyerAsked } : none;
		}
		if (entry.document.type !== 'creditNote') return none;
		const note = await this.creditNotes?.get(entry.document.id);
		const atRequest = !!note?.refund?.buyerAsked;
		if (note?.kind === 'lost_in_transit') return { reason: 'parcel_lost', atRequest };
		return { reason: note?.kind === 'goods_returned' ? 'returned' : null, atRequest };
	}

	/** W23: each open dispute holding money from this customer's wallet: one whose order put money in it. */
	async holds(customerId: string): Promise<WalletHold[]> {
		const open = ((await this.disputes?.listOpen(OPEN_DISPUTES_SCANNED)) ?? []).filter(
			(dispute) => dispute.walletHeldINR > 0,
		);
		const mine = await Promise.all(
			open.map(async (dispute) =>
				(await this.wallets.listForOrder(dispute.orderId)).some((entry) => entry.customerId === customerId)
					? dispute
					: null,
			),
		);
		return mine
			.filter((dispute) => dispute !== null)
			.map((dispute) => ({
				orderNumber: dispute.orderNumber,
				amountINR: dispute.walletHeldINR,
				since: dispute.createdAt,
			}));
	}

	/** Wallet brief W12: an order's entries for its Payments card, each with what its refund voucher kept. */
	async forOrder(orderId: string): Promise<OrderWalletEntry[]> {
		const [entries, vouchers] = await Promise.all([
			this.wallets.listForOrder(orderId),
			this.vouchers?.listForOrder(orderId) ?? [],
		]);
		const kept = new Map(vouchers.map((voucher) => [voucher.id, voucher.chargeINR]));
		return entries.map((entry) => ({
			...shown(entry),
			keptINR: (entry.document.type === 'refundVoucher' && kept.get(entry.document.id)) || 0,
		}));
	}
}
