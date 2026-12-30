import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	type OrderWalletEntry,
	type WalletDocumentType,
	type WalletEntry,
	type WalletEntryKind,
	type WalletEntryReason,
	type WalletHold,
	type WalletListQuery,
	type WalletView,
} from '@saha-textile/contracts';
import {
	type CreditNoteRepository,
	type PaymentDisputeRepository,
	type RefundVoucherRepository,
	roundMoney,
	type TransactionContext,
	type WalletRepository,
	walletKey,
} from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

import {
	CREDIT_NOTE_REPOSITORY,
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
		/** W23: the open disputes that hold part of a wallet. */
		@Optional()
		@Inject(PAYMENT_DISPUTE_REPOSITORY)
		private readonly disputes: Pick<PaymentDisputeRepository, 'listOpen'> | null = null,
	) {}

	async move(input: WalletMoveInput, at: Date, context?: TransactionContext): Promise<WalletEntry> {
		const base = walletKey(input.document.type, input.document.id, input.kind);
		const key = input.generation ? `${base}~${input.generation}` : base;
		const earlier = await this.wallets.findByKey(key, context);
		if (earlier) return earlier;
		const rupees = roundMoney(Math.abs(input.amountINR));
		return this.wallets.apply(
			{
				id: `wal_${randomUUID()}`,
				customerId: input.customerId,
				kind: input.kind,
				amountINR: OUT.has(input.kind) ? -rupees : rupees,
				orderId: input.order.id,
				orderNumber: input.order.number,
				document: input.document,
				note: input.note ?? '',
				key,
				at: at.toISOString(),
				by: input.by,
			},
			context,
		);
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

	/**
	 * Holds up to `amountINR` of what can be spent while a dispute is open, and says how much it held (nothing when the
	 * wallet has nothing free). Let go with `release`.
	 */
	async hold(customerId: string, amountINR: number, context?: TransactionContext): Promise<number> {
		const take = Math.min(
			Math.round(amountINR * 100),
			Math.round((await this.available(customerId, context)) * 100),
		);
		if (take <= 0) return 0;
		await this.wallets.hold(customerId, take / 100, context);
		return take / 100;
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
			page.items.map(async (entry) => ({ ...entry, ...(await this.factsOf(entry)) })),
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

	listForOrder(orderId: string, context?: TransactionContext): Promise<WalletEntry[]> {
		return this.wallets.listForOrder(orderId, context);
	}

	/** Wallet brief W12: an order's entries for its Payments card, each with what its refund voucher kept. */
	async forOrder(orderId: string): Promise<OrderWalletEntry[]> {
		const [entries, vouchers] = await Promise.all([
			this.wallets.listForOrder(orderId),
			this.vouchers?.listForOrder(orderId) ?? [],
		]);
		const kept = new Map(vouchers.map((voucher) => [voucher.id, voucher.chargeINR]));
		return entries.map((entry) => ({
			...entry,
			keptINR: (entry.document.type === 'refundVoucher' && kept.get(entry.document.id)) || 0,
		}));
	}
}
