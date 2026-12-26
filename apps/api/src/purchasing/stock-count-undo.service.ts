import { randomUUID } from 'node:crypto';

import { Body, Controller, ForbiddenException, HttpCode, Inject, Injectable, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { type AdjustmentRequest, StockCount, StockCountReverse } from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	type CountReversalLine,
	type CountReversalRefusal,
	type InventoryCostLayerRepository,
	type PurchaseEntryRepository,
	type StockCountRepository,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockReadRepository,
	type TransactionContext,
	countGainKey,
	countReversalLines,
	countReversalRefusal,
	describeUnits,
	istDay,
	roundMoney,
	takenByBills,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	INVENTORY_COST_LAYER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { YearEndStockService } from '../ledger/year-end-stock';
import { AtPlace } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { PurchasingSupport, actorOf, missing, refuse } from './purchasing-support';
import { StockAdjustmentBooks } from './stock-adjustment-books';
import { StockCountsService } from './stock-counts.service';
import { StockWriter } from './stock-writer';

const REFUSED: Record<CountReversalRefusal, string> = {
	count_not_posted: 'Only a posted count can be reversed.',
	count_already_reversed: 'This count is already reversed.',
	count_changed_nothing: 'This count found no difference, so there is nothing to reverse.',
	count_taken_by_bills:
		'Every piece this count found over came with a bill entered later, so there is nothing left to reverse.',
};

/** The key a count's one reversal is recorded under (`once-per.ts`: one stock adjustment record per request key). */
export const countReversalKey = (countId: string): string => `count-reversal:${countId}`;

const isDuplicateKey = (error: unknown): boolean => (error as { code?: number } | null)?.code === 11000;

/**
 * Reverse a posted stock count (the super admin, as for a hand adjustment). Every difference it posted is turned round
 * in one transaction: the pieces a shortage took out go back onto the cost layers they were drawn from, the pieces a
 * surplus added leave the layer the count made, and each voucher is reversed line for line (its input tax with it). The
 * count stays posted and reads as it was, marked with its reversal; the reversal is a record of its own under Stock
 * approvals, with its own stock adjustment number.
 *
 * Dated the day it is reversed, as a hand adjustment's undo is; a count booked to a closing year that is still open is
 * turned round on that year's last day, so the year closes as if it was never taken. The input tax such a count took
 * back is an entry of its own, and it is given back on a day of its own: the undo's day or, when that month's GST return
 * is filed or its purchases are locked, the first GST month still open. A filed month never changes.
 */
@Injectable()
export class StockCountUndoService {
	constructor(
		@Inject(STOCK_COUNT_REPOSITORY) private readonly counts: Pick<StockCountRepository, 'findById' | 'save'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) private readonly requests: Pick<AdjustmentRequestRepository, 'save'>,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: Pick<StockReadRepository, 'layersOf'>,
		@Inject(STOCK_MOVEMENT) private readonly movement: Pick<StockMovementPort, 'move' | 'consumeLayer'>,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY)
		private readonly layers: Pick<InventoryCostLayerRepository, 'releaseFifo' | 'createLayer'>,
		@Inject(StockWriter) private readonly writer: Pick<StockWriter, 'placeOf'>,
		@Inject(PurchasingSupport)
		private readonly support: Pick<PurchasingSupport, 'inTransaction' | 'guardStale' | 'nameOf' | 'record'>,
		@Inject(StockAdjustmentBooks) private readonly books: Pick<StockAdjustmentBooks, 'number' | 'inputTaxDay'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'isSuperAdmin' | 'voucherByKey' | 'reverseForDocument'>,
		/** Whether the closing year a count was booked to is still open. */
		@Inject(YearEndStockService) private readonly years: Pick<YearEndStockService, 'nearestYearEnd'>,
		/**
		 * The items this count had taken off the list to count again. Not optional to the API (a missing provider stops
		 * the start); a service built by hand without it keeps the list as it is.
		 */
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entries: Pick<PurchaseEntryRepository, 'settleCountAgain'> | null = null,
	) {}

	private async load(id: string, context?: TransactionContext): Promise<StockCount> {
		const count = await this.counts.findById(id, context);
		if (!count) throw missing('Stock count');
		return count;
	}

	/** The last day of the closing year a count was booked to, while that year is open; null for any other count. */
	private async openClosingDay(count: StockCount): Promise<string | null> {
		if (count.yearEnd?.differencesTo !== 'closing_year') return null;
		const near = await this.years.nearestYearEnd(istDay(count.startedAt));
		return near && near.year === count.yearEnd.year && !near.closed ? count.yearEnd.yearEnd : null;
	}

	async reverse(
		id: string,
		write: StockCountReverse,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockCount> {
		if (!(await this.ledger.isSuperAdmin(principal)))
			throw new ForbiddenException(accountsRefusal('reverse_super_admin_only'));
		const actor = actorOf(principal);
		const name = await this.support.nameOf(actor);
		const seen = await this.load(id);
		const early = countReversalRefusal(seen);
		if (early) throw refuse(early, REFUSED[early]);
		const today = istDay(now);
		const closingDay = await this.openClosingDay(seen);
		const on = closingDay ?? today;
		const reversalId = `adj_${randomUUID()}`;
		const at = now.toISOString();
		try {
			return await this.support.guardStale(() =>
				this.support.inTransaction(async (context) => {
					// Read again in the transaction: of two presses at one moment, the second finds it reversed.
					const count = await this.load(id, context);
					const refusal = countReversalRefusal(count);
					if (refusal) throw refuse(refusal, REFUSED[refusal]);
					const lines = countReversalLines(count);
					// Its own stock adjustment number, in the year of the day it is booked on.
					const number = await this.books.number(
						context,
						closingDay ? new Date(`${closingDay}T06:30:00.000Z`) : now,
						{ holder: { kind: 'stockAdjustment', id: reversalId }, by: actor },
					);
					const locationId = count.posting?.locationId ?? (await this.writer.placeOf(count.locationId));
					for (const line of lines)
						await this.turnRound(
							count,
							line,
							{ number, reason: write.reason, on, at, actor, locationId },
							context,
						);
					const journalNumbers: string[] = [];
					// Each item's entry, then the input tax a year-end count took back in an entry of its own. What later
					// bills turned back of its gain goes round with them: one entry a bill for all its items, so every item's
					// entry is turned round here, and what is left in the books is exactly what moves above.
					const bills = new Set(
						count.lines.flatMap((line) => (line.cameWith ?? []).map((bill) => bill.entryId)),
					);
					const entries = [
						...count.lines
							.filter((line) => line.difference)
							.flatMap((line) => {
								const key = `stockAdjustment:${count.id}:${line.variantId}`;
								return [
									{ key, inputTax: false },
									{ key: `${key}:itc`, inputTax: true },
								];
							}),
						...[...bills].map((entryId) => ({ key: countGainKey(entryId, count.id), inputTax: false })),
					];
					for (const { key, inputTax } of entries) {
						const voucher = await this.ledger.voucherByKey(key, context);
						// Nothing was posted under it, or the entry was already reversed on its own voucher page.
						if (!voucher || voucher.reversedById) continue;
						const from = on < voucher.date ? voucher.date : on;
						const date = inputTax ? await this.books.inputTaxDay(from, today, locationId) : from;
						const reversal = await this.ledger.reverseForDocument(
							voucher.id,
							{
								date,
								reason: `stock count ${count.number} reversed by ${number}: ${write.reason}`,
								idempotencyKey: `${key}:undo`,
							},
							context,
							actor,
							mayPostWhenClosed(principal),
							// The closing year is open (checked above): its last day takes this like the count's own entry.
							{ yearEndStep: !inputTax && date === closingDay },
						);
						journalNumbers.push(reversal.number);
					}
					await this.requests.save(
						this.record(count, {
							id: reversalId,
							number,
							journalNumber: journalNumbers[0] ?? null,
							reason: write.reason,
							actor,
							name,
							at,
							locationId: count.locationId ?? null,
						}),
						countReversalKey(count.id),
						context,
					);
					const next: StockCount = {
						...count,
						// Copied value: the name is kept as on this day on purpose.
						reversal: {
							adjustmentNumber: number,
							journalNumbers,
							reason: write.reason,
							by: actor,
							byName: name,
							at,
						},
						updatedBy: actor,
					};
					const version = await this.counts.save(next, count.version, context);
					await this.entries?.settleCountAgain({ reopen: count.id }, context);
					// What was turned round, each in the unit it is sold by: what later bills took of a surplus stays theirs.
					const turned = count.lines.flatMap(({ variantId, soldBy }) =>
						lines
							.filter((line) => line.variantId === variantId)
							.map(({ quantityDelta }) => ({
								units: Math.abs(quantityDelta),
								soldBy,
								back: quantityDelta > 0,
							})),
					);
					const moved = [
						{ rows: turned.filter((line) => line.back), what: 'put back' },
						{ rows: turned.filter((line) => !line.back), what: 'taken out' },
					]
						.filter(({ rows }) => rows.length)
						.map(({ rows, what }) => `${describeUnits(rows)} ${what}`)
						.join(', ');
					await this.support.record(
						{
							actor,
							action: 'stock.count.reverse',
							entityType: 'stock_count',
							entityId: count.id,
							text: `${name} reversed count ${count.number} with ${number}: ${moved}${journalNumbers.length ? `, ${journalNumbers.join(', ')}` : ''}. Reason: ${write.reason}.`,
							facts: { number, journals: journalNumbers.length },
						},
						context,
					);
					return { ...next, version };
				}),
			);
		} catch (error) {
			if (error instanceof StockMovementRefusedError)
				throw refuse(
					'stock_moved_meanwhile',
					'Pieces this count added have been sold, moved or kept for orders since, so it cannot be reversed. Take a new count.',
				);
			// Another press recorded the reversal first: its key is taken (one per count).
			if (isDuplicateKey(error)) throw refuse('count_already_reversed', REFUSED.count_already_reversed);
			throw error;
		}
	}

	/** One item's difference turned round: its cost layers, then its stock, where the count corrected it. */
	private async turnRound(
		count: StockCount,
		line: CountReversalLine,
		of: { number: string; reason: string; on: string; at: string; actor: string | null; locationId: string | null },
		context: TransactionContext,
	): Promise<void> {
		const units = Math.abs(line.quantityDelta);
		if (line.quantityDelta > 0) {
			if (line.layers)
				await this.layers.releaseFifo(
					{ variantId: line.variantId, allocations: line.layers, on: of.on },
					context,
				);
			// Posted before a count kept its layers: the pieces come back at the cost they left at, on a layer of their own.
			else
				await this.layers.createLayer(
					{
						id: `lay_${randomUUID()}`,
						variantId: line.variantId,
						purchaseInvoiceId: null,
						sourceType: 'manual_adjustment',
						sourceLineId: null,
						sourceNumber: of.number,
						unitCostINR: line.valueINR / units,
						quantityReceived: units,
						quantityRemaining: units,
						receivedAt: of.at,
						locationId: of.locationId,
					},
					context,
					of.on,
				);
		} else {
			// The layer the count made for the pieces it found; sold from since, it no longer holds them all.
			const made =
				line.layers ??
				(await this.stock.layersOf(line.variantId))
					.filter(
						(layer) =>
							layer.sourceType === 'manual_adjustment' &&
							layer.sourceNumber === (count.posting?.adjustmentNumber ?? count.number),
					)
					.map((layer) => ({ layerId: layer.id, quantity: units }));
			if (!made.length) throw new StockMovementRefusedError(line.variantId);
			for (const layer of made) await this.movement.consumeLayer(layer.layerId, layer.quantity, context, of.on);
		}
		await this.movement.move(
			{
				variantId: line.variantId,
				productId: line.productId,
				quantityDelta: line.quantityDelta,
				heldDelta: 0,
				source: 'stock_count',
				reasonCode: 'manual_recount_correction',
				note: of.reason,
				referenceType: 'stock_count',
				referenceId: count.id,
				referenceNumber: of.number,
				actorUserId: of.actor,
				approverUserId: of.actor,
				at: of.at,
				on: of.on,
				// The pieces the count found leave the place it counted only while they are free there.
				...(of.locationId
					? { locationId: of.locationId, ...(line.quantityDelta < 0 ? { guardLocation: true } : {}) }
					: {}),
			},
			context,
		);
	}

	/** The reversal's own record, beside the count's: the opposite differences, its number, who and why. */
	private record(
		count: StockCount,
		of: {
			id: string;
			number: string;
			journalNumber: string | null;
			reason: string;
			actor: string | null;
			name: string;
			at: string;
			locationId: string | null;
		},
	): AdjustmentRequest {
		const { totals } = count;
		// What later bills took of the pieces found over isn't turned round: the bills keep it.
		const kept = { piece: 0, metre: 0, gainINR: 0 };
		for (const line of count.lines) {
			const { units, gainINR } = takenByBills(line);
			kept[line.soldBy] += units;
			kept.gainINR += gainINR;
		}
		return {
			id: of.id,
			kind: 'count',
			variantId: null,
			productId: null,
			sku: null,
			title: `${count.number} · ${count.label}`,
			imageUrl: null,
			soldBy: 'piece',
			action: null,
			quantity: kept.piece - totals.netPieces,
			reasonCode: 'manual_recount_correction',
			holdId: null,
			note: of.reason,
			photoAssetIds: [],
			valueAtCostINR: totals.netValueINR === null ? null : roundMoney(kept.gainINR - totals.netValueINR),
			costBreakdown: null,
			countId: count.id,
			countNumber: count.number,
			countSummary: {
				skus: totals.skus,
				differences: totals.differences,
				missing: totals.foundPieces - kept.piece,
				found: totals.missingPieces,
				missingTenths: totals.foundTenths - kept.metre,
				foundTenths: totals.missingTenths,
			},
			status: 'applied',
			requestedBy: of.actor,
			requestedByName: of.name,
			requestedAt: of.at,
			decidedBy: of.actor,
			decidedByName: of.name,
			decidedAt: of.at,
			rejectReason: null,
			selfApproved: true,
			locationId: of.locationId,
			number: of.number,
			journalNumber: of.journalNumber,
			reverses: count.id,
		};
	}
}

@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/stock-counts')
export class StockCountUndoController {
	constructor(
		private readonly undo: StockCountUndoService,
		private readonly counts: StockCountsService,
	) {}

	@AtPlace('stockCount', 'actEvery')
	@Post(':id/reverse')
	@HttpCode(200)
	@RequirePermissions('stock.approve')
	@Returns(StockCount)
	@ApiOperation({
		operationId: 'reverseStockCount',
		summary: 'Super admin: every difference a posted count made is turned round; the count stays, marked reversed',
	})
	async reverse(
		@Param('id') id: string,
		@Body(new ZodValidationPipe(StockCountReverse)) body: StockCountReverse,
		@Principal() principal?: AuthenticatedPrincipal,
	) {
		await this.undo.reverse(id, body, principal);
		return this.counts.get(id, principal);
	}
}
