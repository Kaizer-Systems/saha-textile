import { Inject, Injectable } from '@nestjs/common';
import {
	type WalletDocumentType,
	type WalletEntry,
	type WalletEntryKind,
	type WalletListQuery,
	type WalletView,
} from '@saha-textile/contracts';
import { type TransactionContext, type WalletRepository, walletKey } from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

import { WALLET_REPOSITORY } from '../infra/tokens';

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

const OUT: ReadonlySet<WalletEntryKind> = new Set(['spent', 'refund_undone', 'paid_in_paypal']);

/**
 * The shop wallet (owner, 29 Nov 2026): refunds of PayPal-paid orders in, spends on orders out, each from its own
 * document and in that document's transaction. Applying the same document twice returns the first entry unchanged.
 */
@Injectable()
export class WalletService {
	constructor(@Inject(WALLET_REPOSITORY) private readonly wallets: WalletRepository) {}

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

	async view(customerId: string, query: WalletListQuery): Promise<WalletView> {
		const [balanceINR, page] = await Promise.all([
			this.wallets.balance(customerId),
			this.wallets.list(customerId, query),
		]);
		return {
			customerId,
			balanceINR,
			entries: page.items,
			total: page.total,
			page: query.page,
			pageSize: query.pageSize,
		};
	}

	listForOrder(orderId: string): Promise<WalletEntry[]> {
		return this.wallets.listForOrder(orderId);
	}
}
