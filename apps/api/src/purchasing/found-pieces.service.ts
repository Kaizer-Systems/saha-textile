import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { AdjustmentRequest } from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	firstMomentOf,
	formatQuantity,
	type StockItemFacts,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { ADJUSTMENT_REQUEST_REPOSITORY } from '../infra/tokens';
import { PurchasingSupport } from './purchasing-support';
import { StockAdjustmentBooks } from './stock-adjustment-books';
import { StockWriter } from './stock-writer';

/** The sale a paper leaf was written for: its number as printed, its shop, and the day the books take it. */
export interface LeafSold {
	number: string;
	locationId: string;
	booksOn: string;
	/** The leaf itself, one key for each: the same leaf never brings the same pieces in twice. */
	key: string;
	/** The person entering it may post into a month closed for staff. */
	mayPostWhenClosed: boolean;
}

/** What a leaf sold of one item. */
export interface PiecesSold {
	variantId: string;
	quantity: number;
}

/** An item a leaf sold more of than every place together had free, and how many more. */
export interface PiecesLacking {
	fact: StockItemFacts;
	quantity: number;
}

/**
 * Pieces that a paper leaf sold while no place has them in stock (the developer's answer to date rules, version 2, "the
 * rest comes into stock and the item is counted again"). The customer took them, so they were on the shelf although the
 * stock says otherwise: they first come in as an ordinary found adjustment, with its own number, its own voucher and a
 * note naming the leaf, and are sold right after, on the same day and in the same transaction. A later count that finds
 * none then takes the same value off again, so the two come to nothing. No GST in it: nothing was bought.
 */
@Injectable()
export class FoundPieces {
	constructor(
		private readonly writer: StockWriter,
		private readonly support: PurchasingSupport,
		private readonly books: StockAdjustmentBooks,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY)
		private readonly requests: Pick<AdjustmentRequestRepository, 'save'>,
	) {}

	/**
	 * How many pieces of each item no place has free: what was sold, less what is free everywhere together. Items whose
	 * stock isn't tracked never lack any. Inside a transaction, give it its `context`: what it answers and the sale's own
	 * guarded movement then judge the same moment.
	 */
	async lacking(sold: readonly PiecesSold[], context?: TransactionContext): Promise<PiecesLacking[]> {
		const wanted = new Map<string, number>();
		for (const { variantId, quantity } of sold) wanted.set(variantId, (wanted.get(variantId) ?? 0) + quantity);
		const out: PiecesLacking[] = [];
		// One read after the other: a transaction's session takes one operation at a time.
		for (const [variantId, quantity] of wanted) {
			const fact = await this.writer.facts(variantId);
			if (!fact.tracked) continue;
			const short = quantity - Math.max(0, await this.writer.freeInAll(fact, context));
			if (short > 0) out.push({ fact, quantity: short });
		}
		return out;
	}

	/** Brings in what `lacking` found, inside the sale's transaction and before the sale; answers the adjustments made. */
	async bringIn(
		lacking: readonly PiecesLacking[],
		leaf: LeafSold,
		actor: string | null,
		context: TransactionContext,
		now = new Date(),
	): Promise<AdjustmentRequest[]> {
		const name = await this.support.nameOf(actor);
		const images = await this.support.thumbnails(lacking.map(({ fact }) => fact.galleryAssetId));
		const made: AdjustmentRequest[] = [];
		for (const { fact, quantity } of lacking) {
			const imageUrl = fact.galleryAssetId ? (images.get(fact.galleryAssetId) ?? null) : null;
			made.push(await this.one(fact, quantity, leaf, { actor, name, imageUrl }, context, now));
		}
		return made;
	}

	private async one(
		fact: StockItemFacts,
		quantity: number,
		leaf: LeafSold,
		{ actor, name, imageUrl }: { actor: string | null; name: string; imageUrl: string | null },
		context: TransactionContext,
		now: Date,
	): Promise<AdjustmentRequest> {
		const id = `adj_${randomUUID()}`;
		// The number, the voucher and the movement all carry the day the books take the sale.
		const booked = new Date(firstMomentOf(leaf.booksOn));
		const note = `Sold on paper leaf ${leaf.number}, with none left in stock. Count this item.`;
		const number = await this.books.number(context, booked, { holder: { kind: 'stockAdjustment', id }, by: actor });
		const change = { action: 'add', quantity, reasonCode: 'manual_recount_correction' } as const;
		const done = await this.writer.apply(
			{
				...change,
				variantId: fact.variantId,
				holdReason: null,
				holdId: null,
				note,
				referenceType: 'stock_adjustment',
				referenceId: id,
				referenceNumber: number,
				actor,
				approver: actor,
				source: 'manual_adjustment',
				locationId: leaf.locationId,
				on: leaf.booksOn,
				// Nothing was bought, so no input tax was taken: a count that finds none takes none back.
				inputTaxRatePct: 0,
			},
			context,
		);
		const posting = await this.books.posted(
			{
				...change,
				id,
				outcome: null,
				hsnCode: fact.hsnCode,
				valueINR: done.valueINR,
				layers: done.layers,
				locationId: done.locationId,
				mayPostWhenClosed: leaf.mayPostWhenClosed,
			},
			number,
			context,
			actor,
			booked,
		);
		const at = now.toISOString();
		const record: AdjustmentRequest = {
			...change,
			id,
			kind: 'adjustment',
			variantId: fact.variantId,
			productId: fact.productId,
			sku: fact.sku,
			title: fact.title['en'] ?? fact.sku,
			imageUrl,
			soldBy: fact.soldBy,
			holdId: null,
			note,
			photoAssetIds: [],
			valueAtCostINR: null,
			costBreakdown: null,
			countId: null,
			countNumber: null,
			countSummary: null,
			status: 'applied',
			requestedBy: actor,
			requestedByName: name,
			requestedAt: at,
			decidedBy: actor,
			decidedByName: name,
			decidedAt: at,
			rejectReason: null,
			// Made and posted at once with the leaf: nobody was asked.
			selfApproved: true,
			locationId: done.locationId,
			...posting,
			applied: { onHandBefore: done.onHandBefore, onHandAfter: done.onHandAfter, layers: done.layers },
		};
		await this.requests.save(record, `${leaf.key}:${fact.variantId}`, context);
		const say = (units: number) => formatQuantity(units, fact.soldBy);
		await this.support.record(
			{
				actor,
				action: 'stock.add',
				entityType: 'stock_adjustment',
				entityId: id,
				text: `${name} entered paper leaf ${leaf.number}: ${say(quantity)} × ${fact.sku} sold there had none in stock, so it came in as found (${number}). Stock ${say(done.onHandBefore)} → ${say(done.onHandAfter)}. Count this item.`,
				facts: { variantId: fact.variantId, sku: fact.sku, leaf: leaf.number },
			},
			context,
		);
		return record;
	}
}
