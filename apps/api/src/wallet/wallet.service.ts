import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	type OrderWalletEntry,
	type WalletDocumentType,
	type WalletEntry,
	type WalletEntryKind,
	type WalletListQuery,
	type WalletView,
} from '@saha-textile/contracts';
import {
	type RefundVoucherRepository,
	type TransactionContext,
	type WalletRepository,
	walletKey,
} from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

import { REFUND_VOUCHER_REPOSITORY, WALLET_REPOSITORY } from '../infra/tokens';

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
}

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
		private readonly vouchers: Pick<RefundVoucherRepository, 'listForOrder'> | null = null,
	) {}

	async move(input: WalletMoveInput, at: Date, context?: TransactionContext): Promise<WalletEntry> {
		const key = walletKey(input.document.type, input.document.id, input.kind);
		const earlier = await this.wallets.findByKey(key, context);
		if (earlier) return earlier;
		const rupees = Math.round(Math.abs(input.amountINR) * 100) / 100;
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

	/** What can be spent: the balance less what an open dispute holds (30 Nov 2026). */
	async available(customerId: string, context?: TransactionContext): Promise<number> {
		const [balance, held] = await Promise.all([
			this.wallets.balance(customerId, context),
			this.wallets.held(customerId, context),
		]);
		return Math.max(0, Math.round((balance - held) * 100) / 100);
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
		const [balanceINR, heldINR, page] = await Promise.all([
			this.wallets.balance(customerId),
			this.wallets.held(customerId),
			this.wallets.list(customerId, query),
		]);
		return {
			customerId,
			balanceINR,
			heldINR,
			entries: page.items,
			total: page.total,
			page: query.page,
			pageSize: query.pageSize,
		};
	}

	listForOrder(orderId: string): Promise<WalletEntry[]> {
		return this.wallets.listForOrder(orderId);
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
