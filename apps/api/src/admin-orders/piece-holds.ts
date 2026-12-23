import { randomUUID } from 'node:crypto';

import { ConflictException, Inject, Injectable } from '@nestjs/common';
import type { HoldReason, Order, StockOutNote, StockOutReason } from '@saha-textile/contracts';
import {
	cantGoStock,
	noteOutcomes,
	type StockHoldRepository,
	type StockMovementPort,
	StockMovementRefusedError,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { codedRefusal } from '../common/coded-refusal';
import { STOCK_HOLD_REPOSITORY, STOCK_MOVEMENT } from '../infra/tokens';
import { OrderStock } from './order-stock';

const REASON_WORDS: Record<StockOutReason, string> = {
	damaged: 'damaged or torn',
	stained: 'stained',
	missing: 'missing from the shelf',
	wrong_item: 'not the item ordered',
	other: 'other',
};
const HOLD: Record<ReturnType<typeof cantGoStock>, HoldReason> = {
	hold_damaged: 'damaged',
	hold_check: 'quality_check',
	remove_missing: 'missing',
};

/** A piece marked "Can't go" on a stock-out note, as the stock step reads it. */
export interface BadPiece {
	quantity: number;
	reason: StockOutReason;
	comment: string;
}

/**
 * What the stock does with pieces a stock-out note marked "Can't go" (Order to Invoice brief; OS-12, OS-14, audit
 * verdict 23 Dec 2026). One step for every caller, inside the caller's transaction: the note's invoice, the note closed
 * with nothing to invoice, and an order cancelled while its note is open (so a piece marked damaged never goes back on
 * sale with the rest).
 *
 * A left-out piece is let go of by the order, then held where it is (as damaged, for a check, or as missing). A
 * swapped piece's bad twin is held out of the place's own free stock: the place must hold a spare (the place guard is
 * on), or the step is refused with the piece's SKU. A made-to-order piece has no stock, so nothing moves for it.
 */
@Injectable()
export class PieceHolds {
	constructor(
		@Inject(STOCK_MOVEMENT) private readonly stock: Pick<StockMovementPort, 'move'>,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: Pick<StockHoldRepository, 'save'>,
		private readonly orderStock: OrderStock,
	) {}

	/** Holds one bad piece at the note's place. `spare`: it comes out of free stock, which must cover it there. */
	private async hold(
		note: Pick<StockOutNote, 'id' | 'number' | 'locationId'>,
		line: Order['lines'][number],
		variantId: string,
		piece: BadPiece,
		spare: boolean,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const reason = HOLD[cantGoStock(piece.reason)];
		const words = `${REASON_WORDS[piece.reason]}${piece.comment ? `: ${piece.comment}` : ''} · ${note.number}`;
		try {
			await this.stock.move(
				{
					variantId,
					productId: line.productId,
					quantityDelta: 0,
					heldDelta: piece.quantity,
					reservedDelta: 0,
					source: 'hold',
					reasonCode: null,
					note: `Stock-out note ${note.number}`,
					referenceType: 'stockOutNote',
					referenceId: note.id,
					referenceNumber: note.number,
					actorUserId: actorId,
					approverUserId: null,
					at,
					locationId: note.locationId,
					...(spare ? { guardLocation: true } : {}),
				},
				context,
			);
		} catch (error) {
			// OS-12: no spare piece is free at this place any more (it was sold meanwhile).
			if (error instanceof StockMovementRefusedError)
				throw new ConflictException(
					codedRefusal(
						'stock_out_swap_no_spare',
						`No spare piece of ${line.sku} is free at this place`,
						'rows',
						{ sku: line.sku },
					),
				);
			throw error;
		}
		// Copied values: the hold keeps the note's number and the reason as marked, as issued on purpose (a hold is a
		// record of that day's check).
		await this.holds.save(
			{
				id: `hold_${randomUUID()}`,
				variantId,
				productId: line.productId,
				quantity: piece.quantity,
				reason,
				note: words,
				since: at,
				byId: actorId,
				status: 'open',
				closedAt: null,
				closedBy: null,
				entryId: null,
				locationId: note.locationId,
			},
			context,
		);
	}

	/** A note's "Can't go" rows by line, with the line and the variant each holds stock on; made-to-order lines left out. */
	private rows(order: Order, note: StockOutNote) {
		return noteOutcomes(note.rows).flatMap((outcome) => {
			const line = order.lines.find((row) => row.lineId === outcome.lineId);
			// OS-02: a made-to-order piece is made for the order; no stock is kept, held or swapped for it.
			if (!line || line.madeToOrder) return [];
			const variantId = note.rows.find((row) => row.lineId === outcome.lineId)?.variantId as string;
			return [{ outcome, line, variantId }];
		});
	}

	/** A note's left-out pieces: each let go of by the order, then held where it is with its reason. */
	async leaveOut(
		order: Order,
		note: StockOutNote,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		for (const { outcome, line, variantId } of this.rows(order, note))
			for (const piece of outcome.leftOut) {
				await this.orderStock.release(order, [{ ...line, quantity: piece.quantity }], actorId, context, at);
				await this.hold(note, line, variantId, piece, false, actorId, at, context);
			}
	}

	/**
	 * A note's swapped pieces: each bad twin held out of the place's own free stock (refused with the SKU when the
	 * place holds no spare). On a cancel this runs after the order's own pieces are let go of, so there is always one.
	 */
	async holdSwapped(
		order: Order,
		note: StockOutNote,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		for (const { outcome, line, variantId } of this.rows(order, note))
			for (const piece of outcome.swapped)
				await this.hold(note, line, variantId, piece, true, actorId, at, context);
	}

	/**
	 * Every "Can't go" row of a note, put where it belongs before its good pieces are sold: left-out pieces let go of
	 * and held, swapped pieces' bad twins held from free stock.
	 */
	async settle(
		order: Order,
		note: StockOutNote,
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		await this.leaveOut(order, note, actorId, at, context);
		await this.holdSwapped(order, note, actorId, at, context);
	}
}
