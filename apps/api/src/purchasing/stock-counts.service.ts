import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	AdjustmentRequest,
	StockCount,
	StockCountEntry,
	StockCountFinish,
	StockCountLine,
	StockCountPost,
	StockCountStart,
} from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	type CashRepository,
	type PurchaseEntryRepository,
	roundMoney,
	StaleVersionError,
	STOCK_COUNT_TURN,
	type StockCountRepository,
	StockMovementRefusedError,
	type StockOutNoteRepository,
	type StockReadRepository,
	type TransactionContext,
	countLineDifference,
	describeUnits,
	fifoDraw,
	formatQuantity,
	formatRupees,
	istDay,
	latestKnownCostINR,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { YearEndStockService } from '../ledger/year-end-stock';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	CASH_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
	STOCK_OUT_NOTE_REPOSITORY,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { offShelfAt } from './off-shelf';
import { PurchasingSupport, actorOf, canSeeCost, holds, missing, refuse } from './purchasing-support';
import { StockAdjustmentBooks } from './stock-adjustment-books';
import { StockWriter, type StockChangeResult } from './stock-writer';

/** How many times a counter's save is merged and retried when another phone saved first. */
const COUNT_SAVE_ATTEMPTS = 6;

/** The lines not counted yet the books expect nothing on, as they stand when the count is read (V-17). */
const emptyLinesOf = (count: StockCount): StockCountLine[] =>
	count.lines.filter((line) => line.counted === null && line.expected === 0);

/** The reason lines stay uncounted, with who gave it and when; none once every line is counted (V-17, SB-04). */
function uncountedWith(
	lines: number,
	reason: string | null | undefined,
	given: { by: string | null; byName: string; at?: string },
): Pick<StockCount, 'uncountedReason' | 'uncountedGiven'> {
	if (!lines || !reason) return { uncountedReason: null, uncountedGiven: null };
	const { by, byName, at = new Date().toISOString() } = given;
	return { uncountedReason: reason, uncountedGiven: { by, byName, at, lines } };
}

/**
 * Stock counts (c01–c03, g02): counted without closing the shop. Expected = stock at the start +
 * every movement since (sales, purchases, returns), so sales during the count are added back.
 * Posting writes each difference as a count correction; without Approve write-offs the count
 * waits for approval like any write-off (P2).
 */
@Injectable()
export class StockCountsService {
	constructor(
		@Inject(STOCK_COUNT_REPOSITORY) private readonly counts: StockCountRepository,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) private readonly requests: AdjustmentRequestRepository,
		@Inject(DocumentNumbersService) private readonly numbers: Pick<DocumentNumbersService, 'issue'>,
		private readonly writer: StockWriter,
		private readonly support: PurchasingSupport,
		/** D5: a count's differences take a stock adjustment number and go to the books like any adjustment. */
		@Optional() @Inject(StockAdjustmentBooks) private readonly adjustmentBooks: StockAdjustmentBooks | null = null,
		/** A-27, V-17: the year end a count lies near, its distance and whether that year is closed. */
		@Optional()
		@Inject(YearEndStockService)
		private readonly yearEnd: Pick<YearEndStockService, 'nearestYearEnd'> | null = null,
		/** Pieces off the shelf for orders, so the counters know which to count and which to leave out. */
		@Optional()
		@Inject(STOCK_OUT_NOTE_REPOSITORY)
		private readonly notes: Pick<StockOutNoteRepository, 'openPieces' | 'invoicedAwaitingDispatch'> | null = null,
		/**
		 * The items waiting to be counted again: what a posted count counted leaves the list. Not optional to the API (a
		 * missing provider stops the start); a service built by hand without it keeps the list as it is.
		 */
		@Inject(PURCHASE_ENTRY_REPOSITORY)
		private readonly entries: Pick<PurchaseEntryRepository, 'settleCountAgain'> | null = null,
		/** Its turn with the bills being posted (`STOCK_COUNT_TURN`); as above, only a service built by hand lacks it. */
		@Inject(CASH_REPOSITORY)
		private readonly turns: Pick<CashRepository, 'takeTurns'> | null = null,
	) {}

	/**
	 * A-27, V-17: the end of an open year a count was taken near; null near none, or near one closed already. A count of
	 * everything within the distance is a year-end count: its blank lines need a reason at Finish and Post.
	 */
	private async openYearEnd(count: StockCount): Promise<NonNullable<StockCount['nearYearEnd']> | null> {
		const near = this.yearEnd ? await this.yearEnd.nearestYearEnd(istDay(count.startedAt)) : null;
		if (!near || near.closed) return null;
		const { closed: _open, ...open } = near;
		return { ...open, reasonForUncounted: count.scope.kind === 'all' && near.within };
	}

	/** V-17: lines not counted refuse a year-end count without a reason; the count says how many are not counted. */
	private async uncounted(count: StockCount, reason: string | null | undefined): Promise<number> {
		const blank = count.lines.filter((line) => line.counted === null).length;
		if (blank && !reason && (await this.openYearEnd(count))?.reasonForUncounted)
			throw refuse(
				'count_uncounted_reason',
				`${blank} line${blank === 1 ? ' is' : 's are'} not counted on a year-end count. Say why, or count them.`,
				'reason',
				{ count: blank },
			);
		return blank;
	}

	/**
	 * V-17: the empty lines confirmed in one logged step, "none found for the rest": every line not counted that the
	 * books expect nothing on is counted as nought, by this person, now. Lines with stock in the books, below nought
	 * too, still need counting. The count is read, saved and logged in one step, so a figure somebody saved a moment
	 * before is kept, and a second press finds nothing left to count.
	 */
	async confirmZeroLines(id: string, principal: AuthenticatedPrincipal | undefined): Promise<StockCount> {
		const actor = actorOf(principal);
		const name = await this.support.nameOf(actor);
		const version = await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				const count = await this.load(id, context);
				if (count.status !== 'counting')
					throw refuse('count_not_open', 'This count is no longer open for counting.');
				if (
					count.counterIds.length &&
					actor &&
					!count.counterIds.includes(actor) &&
					!holds(principal, 'stock_count.post')
				)
					throw refuse('not_a_counter', 'You are not one of the counters on this count.');
				const empty = new Set(emptyLinesOf(await this.refreshed(count, false)).map((line) => line.variantId));
				if (!empty.size)
					throw refuse('no_empty_lines', 'Every line with nothing in the books is counted already.');
				const now = new Date().toISOString();
				const saved = await this.counts.save(
					{
						...count,
						lines: count.lines.map((line) =>
							empty.has(line.variantId)
								? { ...line, counted: 0, countedBy: actor, countedAt: now, recount: false }
								: line,
						),
						zeroLinesConfirmed: {
							by: actor,
							byName: name,
							at: now,
							lines: (count.zeroLinesConfirmed?.lines ?? 0) + empty.size,
						},
						updatedBy: actor,
					},
					count.version,
					context,
				);
				await this.support.record(
					{
						actor,
						action: 'stock.count.none_found',
						entityType: 'stock_count',
						entityId: id,
						text: `${name} confirmed none found for the rest of ${count.number}: ${empty.size} line${empty.size === 1 ? '' : 's'} with nothing in the books counted as nought.`,
					},
					context,
				);
				return saved;
			}),
		);
		return { ...(await this.get(id, principal)), version };
	}

	private async load(id: string, context?: TransactionContext): Promise<StockCount> {
		const count = await this.counts.findById(id, context);
		if (!count) throw missing('Stock count');
		return count;
	}

	/** `reach`: the locations the reader works for, null for every location (V-19); counts of every location stay. */
	list(query: { filter: string; page: number; pageSize: number }, reach: readonly string[] | null = null) {
		return this.counts.list({ ...query, reach });
	}

	/** c02: whole shop, some categories, chosen SKUs, or what differed last time. */
	async start(body: StockCountStart, actor: string | null): Promise<StockCount> {
		let variantIds: string[];
		if (body.scope.kind === 'skus') variantIds = [...new Set(body.scope.variantIds)];
		else if (body.scope.kind === 'last_differences') variantIds = await this.counts.lastDifferences();
		else
			variantIds = await this.stock.variantIdsInScope({
				kind: body.scope.kind,
				categoryIds: body.scope.categoryIds,
			});
		if (body.scope.kind === 'categories' && body.scope.categoryIds.length === 0) {
			throw refuse('count_pick_category', 'Pick at least one category.', 'scope');
		}
		const facts = await this.stock.items(variantIds);
		const tracked = [...facts.values()].filter((fact) => fact.tracked && fact.productType !== 'bundle');
		if (tracked.length === 0) throw refuse('scope_empty', 'Nothing to count in that choice.', 'scope');
		// SC1: a count of one location expects that location's stock; of every location, the total.
		const here = body.locationId
			? await this.writer.onHandAt(
					tracked.map((fact) => fact.variantId),
					body.locationId,
				)
			: null;
		const onHand = (fact: (typeof tracked)[number]) => (here ? (here.get(fact.variantId) ?? 0) : fact.onHand);
		const images = await this.support.thumbnails(tracked.map((fact) => fact.galleryAssetId));
		const now = new Date().toISOString();
		const names = await this.support.names(body.counterIds);
		const id = `sc_${randomUUID()}`;
		const started = (number: string): StockCount => ({
			id,
			number,
			label: body.label || (body.scope.kind === 'all' ? 'Whole shop' : (tracked[0]?.categoryName ?? number)),
			scope: body.scope,
			locationId: body.locationId,
			blind: body.blind,
			counterIds: body.counterIds,
			counterNames: body.counterIds.map((id) => names.get(id) ?? 'Someone'),
			posting: null,
			status: 'counting',
			startedAt: now,
			startedBy: actor,
			lines: tracked
				.sort((a, b) => a.sku.localeCompare(b.sku))
				.map((fact) => ({
					variantId: fact.variantId,
					productId: fact.productId,
					sku: fact.sku,
					title: fact.title['en'] ?? fact.sku,
					optionsLabel: fact.optionsLabel,
					imageUrl: fact.galleryAssetId ? (images.get(fact.galleryAssetId) ?? null) : null,
					soldBy: fact.soldBy,
					atStart: onHand(fact),
					soldDuring: 0,
					expected: onHand(fact),
					counted: null,
					difference: null,
					valueINR: null,
					note: null,
					countedBy: null,
					countedAt: null,
					recount: false,
					// Read from the notes and parcels each time the count is opened; a saved line's own copy is not used.
					beingChecked: 0,
					soldToShip: 0,
				})),
			totals: emptyTotals(tracked.length),
			postedAt: null,
			postedBy: null,
			approvalRequestId: null,
			updatedBy: actor,
			zeroLinesConfirmed: null,
			uncountedReason: null,
			uncountedGiven: null,
			yearEnd: null,
			version: 1,
		});
		const by = await this.support.nameOf(actor);
		// The number is taken in the same transaction as the count's save (numbering review, 23 Dec 2026): a count that
		// fails to save uses none. It is numbered in the year of the day it is started.
		const save = async (context: TransactionContext): Promise<StockCount> => {
			const made = started(
				await this.numbers.issue(
					'stockCount',
					{ date: this.support.today(), holder: { kind: 'stockCount', id }, by: actor },
					context,
				),
			);
			await this.counts.save(made, null, context);
			await this.support.record(
				{
					actor,
					action: 'stock.count.start',
					entityType: 'stock_count',
					entityId: id,
					text: `${by} started count ${made.number} (${made.label}): ${made.lines.length} SKUs, ${body.blind ? 'blind' : 'expected figures shown'}.`,
				},
				context,
			);
			return made;
		};
		return this.support.adding('stockCount', save, (count) => count);
	}

	/**
	 * Expected, differences and their value as they stand now (sales during the count added back). Audit 2 A-64: a line
	 * already counted adds back only what moved before it was counted; a piece sold after that left the shelf after the
	 * counter saw it, so it is no surplus. What moved after a line was counted is worked out beside it for the review, so
	 * the reviewer sees why the shelf holds another figure by then. A posted or cancelled count reads as it was saved:
	 * its differences and their value are what was posted, whatever moved since.
	 */
	private async refreshed(count: StockCount, seeCost: boolean): Promise<StockCount> {
		if (count.status === 'posted' || count.status === 'cancelled') return settled(count, seeCost);
		const variantIds = count.lines.map((line) => line.variantId);
		const countedAt = new Map(
			count.lines.flatMap((line) => (line.countedAt ? [[line.variantId, line.countedAt] as const] : [])),
		);
		const reviewing = count.status !== 'counting' && countedAt.size > 0;
		const [moved, movedToNow, layers, off] = await Promise.all([
			this.stock.movedSince(variantIds, count.startedAt, count.id, count.locationId ?? null, countedAt),
			reviewing ? this.stock.movedSince(variantIds, count.startedAt, count.id, count.locationId ?? null) : null,
			seeCost ? this.stock.openLayers(variantIds) : Promise.resolve([]),
			// While the count is open: a piece sold on a tax invoice is out of on hand but may still be in the building,
			// and a piece being checked for an order is off its shelf but still ours.
			offShelfAt(this.notes, count.locationId ?? null),
		]);
		// §1: a shortage is valued on the oldest pieces where it is corrected, as posting draws them.
		const here = await this.writer.layersAt(layers, count.locationId ?? null);
		const lines: StockCountLine[] = count.lines.map((line) => {
			const movedSince = moved.get(line.variantId) ?? 0;
			const { expected, difference } = countLineDifference({
				atStart: line.atStart ?? 0,
				movedSince,
				counted: line.counted,
			});
			let valueINR: number | null = null;
			if (seeCost && difference) {
				const ofItem = (layer: { variantId: string }) => layer.variantId === line.variantId;
				if (difference < 0) valueINR = -fifoDraw(here.filter(ofItem), -difference, line.soldBy).valueINR;
				else valueINR = roundMoney(difference * latestKnownCostINR(layers.filter(ofItem)));
			} else if (seeCost) valueINR = 0;
			return {
				...line,
				soldDuring: -Math.min(0, movedSince),
				expected,
				difference,
				valueINR,
				beingChecked: off.checking.get(line.variantId) ?? 0,
				soldToShip: off.sold.get(line.variantId) ?? 0,
				movedAfter:
					movedToNow && line.countedAt ? (movedToNow.get(line.variantId) ?? 0) - movedSince : undefined,
			};
		});
		return { ...count, lines, totals: totalsOf(lines, seeCost) };
	}

	/** A counter on a blind count sees what to count, never what is expected (c02). */
	async get(id: string, principal: AuthenticatedPrincipal | undefined): Promise<StockCount> {
		const seeCost = canSeeCost(principal);
		const fresh = await this.refreshed(await this.load(id), seeCost);
		const open = fresh.status !== 'posted' && fresh.status !== 'cancelled';
		// What the page asks before Finish and Post (SB-04, SB-05), worked out here and never kept.
		const count: StockCount = {
			...fresh,
			...(fresh.status === 'counting' ? { emptyLines: emptyLinesOf(fresh).length } : {}),
			...(open ? { nearYearEnd: await this.openYearEnd(fresh) } : {}),
		};
		const reviewer = holds(principal, 'stock_count.post');
		if (!count.blind || reviewer || count.status === 'posted') return count;
		return {
			...count,
			lines: count.lines.map((line) => ({
				...line,
				atStart: null,
				soldDuring: null,
				expected: null,
				difference: null,
				valueINR: null,
				movedAfter: null,
			})),
			totals: {
				...count.totals,
				differences: 0,
				missingPieces: 0,
				missingTenths: 0,
				missingValueINR: null,
				foundPieces: 0,
				foundTenths: 0,
				foundValueINR: null,
				netPieces: 0,
				netTenths: 0,
				netValueINR: null,
			},
		};
	}

	/**
	 * g02: counts from one phone. Several counters save at once on different lines, so a save that
	 * finds the count changed reloads, lays its own lines over the newer copy, and tries again.
	 */
	async enter(id: string, body: StockCountEntry, principal: AuthenticatedPrincipal | undefined): Promise<StockCount> {
		const actor = actorOf(principal);
		for (let attempt = 1; ; attempt += 1) {
			const count = await this.load(id);
			if (count.status !== 'counting')
				throw refuse('count_not_open', 'This count is no longer open for counting.');
			if (
				count.counterIds.length &&
				actor &&
				!count.counterIds.includes(actor) &&
				!holds(principal, 'stock_count.post')
			) {
				throw refuse('not_a_counter', 'You are not one of the counters on this count.');
			}
			const byVariant = new Map(body.lines.map((row) => [row.variantId, row]));
			for (const row of body.lines) {
				if (!count.lines.some((line) => line.variantId === row.variantId)) {
					throw refuse('not_in_count', 'That item is not part of this count.', row.variantId);
				}
			}
			const now = new Date().toISOString();
			const next: StockCount = {
				...count,
				lines: count.lines.map((line) => {
					const row = byVariant.get(line.variantId);
					if (!row) return line;
					// Audit 2 A-64 (review P4): the same figure again, or a note, keeps when and by whom it was counted, so
					// sales after the first count are never added back; a changed figure is a new count of the line.
					if (line.countedAt && row.counted === line.counted)
						return { ...line, note: row.note, recount: false };
					return {
						...line,
						counted: row.counted,
						note: row.note,
						countedBy: actor,
						countedAt: now,
						recount: false,
					};
				}),
				updatedBy: actor,
			};
			try {
				const version = await this.counts.save(next, count.version);
				return this.get(id, principal).then((view) => ({ ...view, version }));
			} catch (error) {
				if (error instanceof StaleVersionError && attempt < COUNT_SAVE_ATTEMPTS) continue;
				if (error instanceof StaleVersionError) throw await this.support.staleConflict(error);
				throw error;
			}
		}
	}

	/**
	 * Counting done: the count goes to review. Audit 2 S-10: the reviewer is shown the differences as they stand now
	 * (sales during the count added back), as Approve will post them, never the stored lines' empty ones. Saved and
	 * logged in one step.
	 */
	async finish(
		id: string,
		actor: string | null,
		principal?: AuthenticatedPrincipal,
		body: StockCountFinish = {},
	): Promise<StockCount> {
		const name = await this.support.nameOf(actor);
		const { blank, saved } = await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				const count = await this.load(id, context);
				if (count.status !== 'counting')
					throw refuse('count_not_open', 'This count is no longer open for counting.');
				// V-17: blank lines are said out loud, and a year-end count needs the reason.
				const left = await this.uncounted(count, body.reason);
				const reviewed: StockCount = {
					...count,
					status: 'review',
					...uncountedWith(left, body.reason, { by: actor, byName: name }),
					updatedBy: actor,
				};
				const version = await this.counts.save(reviewed, count.version, context);
				await this.support.record(
					{
						actor,
						action: 'stock.count.review',
						entityType: 'stock_count',
						entityId: id,
						text: `${name} finished counting ${count.number}: ${count.lines.length - left} of ${count.lines.length} SKUs counted.${reviewed.uncountedReason ? ` Not counted because: ${reviewed.uncountedReason}` : ''}`,
					},
					context,
				);
				return { blank: left, saved: { ...reviewed, version } };
			}),
		);
		const done = principal ? await this.get(id, principal) : saved;
		return blank ? { ...done, warning: { code: 'lines_uncounted', uncounted: blank } } : done;
	}

	/**
	 * c03 Recount: the differing lines go back to the counters, cleared, saved and logged in one step. Somebody reading
	 * the answer is shown the count as they may see it, with what it asks before Finish.
	 */
	async recount(
		id: string,
		variantIds: readonly string[],
		actor: string | null,
		principal?: AuthenticatedPrincipal,
	): Promise<StockCount> {
		const name = await this.support.nameOf(actor);
		const sent = await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				const count = await this.load(id, context);
				if (count.status !== 'review')
					throw refuse('count_send_back_review_only', 'Only a count under review can be sent back.');
				const wanted = new Set(variantIds);
				const next: StockCount = {
					...count,
					status: 'counting',
					lines: count.lines.map((line) =>
						wanted.has(line.variantId)
							? { ...line, counted: null, countedBy: null, countedAt: null, recount: true }
							: line,
					),
					updatedBy: actor,
				};
				const version = await this.counts.save(next, count.version, context);
				await this.support.record(
					{
						actor,
						action: 'stock.count.recount',
						entityType: 'stock_count',
						entityId: id,
						text: `${name} sent ${wanted.size} line${wanted.size === 1 ? '' : 's'} of ${count.number} back for a recount.`,
					},
					context,
				);
				return { ...next, version };
			}),
		);
		return principal ? this.get(id, principal) : sent;
	}

	/**
	 * c03 Post. With Approve write-offs the differences post at once as count corrections; without
	 * it the count waits in the approvals queue (P2). Uncounted lines stay as they are.
	 */
	async post(
		id: string,
		principal: AuthenticatedPrincipal | undefined,
		body: StockCountPost = {},
	): Promise<StockCount> {
		const actor = actorOf(principal);
		const loaded = await this.refreshed(await this.load(id), true);
		if (loaded.status !== 'review') throw refuse('count_finish_first', 'Finish counting before posting.');
		const reason = body.reason ?? loaded.uncountedReason;
		const blank = await this.uncounted(loaded, reason);
		// A reason given at Finish keeps who gave it; a new one is the poster's.
		const given = reason === loaded.uncountedReason ? loaded.uncountedGiven : null;
		const count: StockCount = {
			...loaded,
			...uncountedWith(blank, reason, given ?? { by: actor, byName: await this.support.nameOf(actor) }),
			yearEnd: await this.yearEndChoice(loaded, body, principal),
		};
		if (count.yearEnd !== (loaded.yearEnd ?? null) || count.uncountedReason !== (loaded.uncountedReason ?? null))
			count.version = await this.support.guardStale(() =>
				this.counts.save({ ...count, updatedBy: actor }, loaded.version),
			);
		const warned = (posted: StockCount): StockCount =>
			blank ? { ...posted, warning: { code: 'lines_uncounted', uncounted: blank } } : posted;
		if (holds(principal, 'stock.approve')) return warned(await this.apply(count.id, actor, actor, true));

		const name = await this.support.nameOf(actor);
		const request: AdjustmentRequest = {
			id: `adj_${randomUUID()}`,
			kind: 'count',
			variantId: null,
			productId: null,
			sku: null,
			title: `${count.number} · ${count.label}`,
			imageUrl: null,
			soldBy: 'piece',
			action: null,
			// A count's request is decided on its summary; its quantity is the net in pieces only.
			quantity: count.totals.netPieces,
			reasonCode: 'manual_recount_correction',
			holdId: null,
			note: '',
			photoAssetIds: [],
			valueAtCostINR: count.totals.netValueINR,
			costBreakdown: null,
			countId: count.id,
			countNumber: count.number,
			// V-19: the request belongs to the location counted (none: every location).
			locationId: count.locationId ?? null,
			countSummary: {
				skus: count.totals.skus,
				differences: count.totals.differences,
				missing: count.totals.missingPieces,
				found: count.totals.foundPieces,
				missingTenths: count.totals.missingTenths,
				foundTenths: count.totals.foundTenths,
			},
			status: 'pending',
			requestedBy: actor,
			requestedByName: name,
			requestedAt: new Date().toISOString(),
			decidedBy: null,
			decidedByName: null,
			decidedAt: null,
			rejectReason: null,
			selfApproved: false,
		};
		const version = await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				await this.requests.save(request, `count:${count.id}:${count.version}`, context);
				const saved = await this.counts.save(
					{ ...count, status: 'awaiting_approval', approvalRequestId: request.id, updatedBy: actor },
					count.version,
					context,
				);
				await this.support.record(
					{
						actor,
						action: 'stock.count.request',
						entityType: 'stock_count',
						entityId: count.id,
						text: countAuditText({
							who: name,
							verb: 'asked to post',
							count,
							at: new Date().toISOString(),
							notCounted: count.lines.filter((line) => line.counted === null).length,
							approver: null,
							selfApproved: false,
							posting: null,
						}),
					},
					context,
				);
				return saved;
			}),
		);
		return warned({ ...count, status: 'awaiting_approval', approvalRequestId: request.id, version });
	}

	/**
	 * A-27: where a count's differences go when it was taken after a year's end while that year is open: the closing
	 * year as at its last day (the default within the distance) or the new year; a reason for the new year within the
	 * distance, and for the closing year beyond it. Null for any other count. Booking into a month locked for ordinary
	 * entries is kept to holders of the year-close permission (accounts.lock).
	 */
	private async yearEndChoice(
		count: StockCount,
		body: StockCountPost,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<StockCount['yearEnd']> {
		const near = await this.openYearEnd(count);
		if (!near || near.days <= 0) {
			if (body.differencesTo)
				throw refuse('count_not_after_year_end', 'This count was not taken after an open year’s end.');
			return null;
		}
		const differencesTo = body.differencesTo ?? (near.within ? 'closing_year' : 'new_year');
		const needsReason = near.within ? differencesTo === 'new_year' : differencesTo === 'closing_year';
		if (needsReason && !body.yearEndReason)
			throw refuse('count_year_end_reason', 'Say why the differences go to this year.', 'yearEndReason');
		return {
			year: near.year,
			yearEnd: near.yearEnd,
			newYear: near.newYear,
			differencesTo,
			reason: body.yearEndReason ?? '',
			by: actorOf(principal),
			byName: await this.support.nameOf(actorOf(principal)),
			at: new Date().toISOString(),
			mayPostLocked: holds(principal, 'accounts.lock'),
		};
	}

	/** Back to review after a rejection (the approver's reason is on the request). */
	async reopen(countId: string, actor: string | null, context: TransactionContext): Promise<void> {
		const count = await this.load(countId, context);
		await this.counts.save(
			{ ...count, status: 'review', approvalRequestId: null, updatedBy: actor },
			count.version,
			context,
		);
	}

	/** Writes each counted difference as a count correction, in one transaction. */
	async apply(
		countId: string,
		actor: string | null,
		approver: string | null,
		selfApproved: boolean,
		alongside?: (context: TransactionContext) => Promise<void>,
	): Promise<StockCount> {
		const posted = await this.support
			.inTransaction(async (context) => {
				await this.turns?.takeTurns([STOCK_COUNT_TURN], null, context);
				const read = await this.load(countId, context);
				if (read.status !== 'review' && read.status !== 'awaiting_approval') {
					throw read.status === 'posted'
						? refuse('count_already_posted', `Count ${read.number} is already posted.`, null, {
								number: read.number,
							})
						: refuse('count_still_open', `Count ${read.number} is still being counted.`, null, {
								number: read.number,
							});
				}
				// Read once this transaction has its turn: a bill or a sale booked just before is in the figures, a bill
				// waits for the count, and a sale that takes a differing item from now on makes the whole step run again.
				const fresh = await this.refreshed(read, true);
				const differing = fresh.lines.filter(
					(line): line is DifferingLine => line.difference !== null && line.difference !== 0,
				);
				const notCounted = fresh.lines.filter((line) => line.counted === null).length;
				const now = new Date().toISOString();
				const books = differing.length ? this.adjustmentBooks : null;
				// A-27: differences booked to the closing year are dated its last day; the input tax goes into the first open
				// GST month from there, naming the count.
				const closingYear = fresh.yearEnd?.differencesTo === 'closing_year' ? fresh.yearEnd : null;
				const booksAt = closingYear ? new Date(`${closingYear.yearEnd}T06:30:00.000Z`) : new Date(now);
				// The stock adjustment number is taken first, so the stock rows and the vouchers carry it.
				const adjustmentNumber = books
					? await books.number(context, booksAt, { holder: { kind: 'stockCount', id: fresh.id }, by: actor })
					: null;
				// §1: the vouchers are booked where the stock was corrected.
				const correctedAt = await this.writer.placeOf(fresh.locationId);
				// Audit R-04: the layers each shortage drew, so its input tax goes back at the rates they came in at.
				const drawn = new Map<string, StockChangeResult['layers']>();
				// What each difference was worth as the stock moved, read here in the transaction: the books take exactly it.
				const worth = new Map<string, number>();
				const touched: NonNullable<NonNullable<StockCount['posting']>['layers']> = [];
				for (const line of differing) {
					const difference = line.difference;
					const applied = await this.writer.apply(
						{
							variantId: line.variantId,
							action: difference < 0 ? 'remove' : 'add',
							quantity: Math.abs(difference),
							reasonCode: 'manual_recount_correction',
							holdReason: null,
							holdId: null,
							note: line.note ?? `Count ${fresh.number}`,
							referenceType: 'stock_count',
							referenceId: fresh.id,
							referenceNumber: adjustmentNumber ?? fresh.number,
							actor,
							approver,
							source: 'stock_count',
							locationId: fresh.locationId ?? null,
							// Audit V-11: booked to the closing year, the stock moves on its last day too, as the books do.
							on: closingYear?.yearEnd,
						},
						context,
					);
					if (difference < 0) drawn.set(line.variantId, applied.layers);
					worth.set(line.variantId, applied.valueINR);
					touched.push(...applied.touched.map((layer) => ({ variantId: line.variantId, ...layer })));
				}
				// Each item that differed is its own voucher: its cost, and on a shortage the input tax taken back.
				let posting: StockCount['posting'] = null;
				if (books && adjustmentNumber) {
					const facts = await this.stock.items(differing.map((line) => line.variantId));
					const yearEnd = closingYear
						? {
								yearEndAdjustment: closingYear.mayPostLocked,
								inputTaxOn: await books.inputTaxDay(closingYear.yearEnd, istDay(now), correctedAt),
								inputTaxNote: `count ${fresh.number}`,
							}
						: undefined;
					const journalNumbers: string[] = [];
					let itcPaise = 0;
					for (const line of differing) {
						const done = await books.posted(
							{
								id: `${fresh.id}:${line.variantId}`,
								action: line.difference < 0 ? 'remove' : 'add',
								quantity: Math.abs(line.difference),
								reasonCode: 'manual_recount_correction',
								outcome: line.difference < 0 ? 'writtenOff' : null,
								hsnCode: facts.get(line.variantId)?.hsnCode ?? null,
								valueINR: worth.get(line.variantId) as number,
								layers: drawn.get(line.variantId),
								locationId: correctedAt,
							},
							adjustmentNumber,
							context,
							approver ?? actor,
							booksAt,
							yearEnd,
						);
						if (done.journalNumber) journalNumbers.push(done.journalNumber);
						itcPaise += Math.round((done.itcReversedINR ?? 0) * 100);
					}
					posting = {
						adjustmentNumber,
						journalNumbers,
						itcReversedINR: itcPaise / 100,
						locationId: correctedAt,
						layers: touched,
					};
				}
				const lines = fresh.lines.map(({ movedAfter: _shownInReview, ...line }) => ({
					...line,
					valueINR: line.difference ? Math.sign(line.difference) * (worth.get(line.variantId) as number) : 0,
				}));
				const next: StockCount = {
					...fresh,
					lines,
					totals: totalsOf(lines, true),
					status: 'posted',
					postedAt: now,
					postedBy: approver ?? actor,
					posting,
					updatedBy: actor,
				};
				const version = await this.counts.save(next, fresh.version, context);
				// Copied value, in the count's own transaction: a bill's goods an earlier count didn't see are counted now.
				await this.entries?.settleCountAgain(
					{
						countedIn: fresh.id,
						variantIds: lines.filter((line) => line.counted !== null).map((line) => line.variantId),
						locationId: fresh.locationId ?? null,
					},
					context,
				);
				if (alongside) await alongside(context);
				await this.support.record(
					{
						actor: approver ?? actor,
						action: 'stock.count.post',
						entityType: 'stock_count',
						entityId: fresh.id,
						text: countAuditText({
							who: await this.support.nameOf(approver ?? actor),
							verb: 'posted',
							count: next,
							at: now,
							notCounted,
							approver: approver ? await this.support.nameOf(approver) : null,
							selfApproved,
							posting,
						}),
					},
					context,
				);
				return { ...next, version };
			})
			.catch(async (error: unknown) => {
				if (error instanceof StockMovementRefusedError) {
					const line = (await this.load(countId)).lines.find((row) => row.variantId === error.variantId);
					const short = line ? await this.writer.shortHere(error, line) : null;
					throw (
						short ??
						refuse(
							'count_below_held',
							'A counted figure is below what is held for that item. Release the held pieces first.',
						)
					);
				}
				throw error;
			});
		return posted;
	}
}

/** A posted or cancelled count as it was saved, its cost figures only for a reader who sees cost. */
function settled(count: StockCount, seeCost: boolean): StockCount {
	const lines = count.lines.map((line) => ({
		...line,
		valueINR: seeCost ? (line.valueINR ?? 0) : null,
		beingChecked: 0,
		soldToShip: 0,
		...(line.cameWith && !seeCost ? { cameWith: line.cameWith.map((bill) => ({ ...bill, gainINR: null })) } : {}),
	}));
	return { ...count, lines, totals: totalsOf(lines, seeCost) };
}

function emptyTotals(skus: number): StockCount['totals'] {
	return {
		skus,
		counted: 0,
		differences: 0,
		missingPieces: 0,
		missingTenths: 0,
		missingValueINR: 0,
		foundPieces: 0,
		foundTenths: 0,
		foundValueINR: 0,
		netPieces: 0,
		netTenths: 0,
		netValueINR: 0,
	};
}

/** A line whose count differs from what was expected. */
type DifferingLine = StockCountLine & { difference: number };

function totalsOf(lines: readonly StockCountLine[], seeCost: boolean): StockCount['totals'] {
	const differing = lines.filter((line): line is DifferingLine => (line.difference ?? 0) !== 0);
	const missing = differing.filter((line) => line.difference < 0);
	const found = differing.filter((line) => line.difference > 0);
	// With cost seen, refreshed() priced every line (0 where nothing differs), so each value is a number.
	const value = (rows: readonly StockCountLine[]) =>
		seeCost ? Math.round(rows.reduce((sum, line) => sum + (line.valueINR as number) * 100, 0)) / 100 : null;
	// Pieces and tenths of a metre are summed apart; short counts come out positive.
	const sum = (rows: readonly DifferingLine[], soldBy: StockCountLine['soldBy'], sign: 1 | -1) =>
		rows.filter((line) => line.soldBy === soldBy).reduce((total, line) => total + sign * line.difference, 0);
	return {
		skus: lines.length,
		counted: lines.filter((line) => line.counted !== null).length,
		differences: differing.length,
		missingPieces: sum(missing, 'piece', -1),
		missingTenths: sum(missing, 'metre', -1),
		missingValueINR: value(missing),
		foundPieces: sum(found, 'piece', 1),
		foundTenths: sum(found, 'metre', 1),
		foundValueINR: value(found),
		netPieces: sum(differing, 'piece', 1),
		netTenths: sum(differing, 'metre', 1),
		netValueINR: value(differing),
	};
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;

/** "24 Nov 2026, 10:40 am IST". */
function istStamp(iso: string): string {
	const date = new Date(iso);
	const day = date.toLocaleDateString('en-IN', {
		timeZone: 'Asia/Kolkata',
		day: 'numeric',
		month: 'short',
		year: 'numeric',
	});
	const time = date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
	return `${day}, ${time.toLowerCase()} IST`;
}

/**
 * The edit log's line for a count asked to post or posted, as an auditor reads it (SA 501 physical verification; the
 * Companies (Accounts) Rules' audit trail): who, when, how many counted, the shortages and the excesses each in pieces
 * and metres kept apart and at cost (a net alone hides differences that cancel out), the net, the stock adjustment and
 * journal numbers that trace it to the ledger, the input tax taken back, what was not counted, and who counted and
 * approved. With nothing different it says so in words.
 */
export function countAuditText(input: {
	who: string;
	verb: 'asked to post' | 'posted';
	count: Pick<StockCount, 'number' | 'label' | 'lines' | 'counterNames'>;
	at: string;
	notCounted: number;
	approver: string | null;
	selfApproved: boolean;
	posting: StockCount['posting'];
}): string {
	const { count } = input;
	// Each item that differs, once: its difference (pieces, or tenths of a metre) and its value at cost when seen.
	const differing = count.lines.flatMap((line) =>
		line.difference ? [{ diff: line.difference, soldBy: line.soldBy, value: line.valueINR }] : [],
	);
	const counted = count.lines.length - input.notCounted;
	const units = (lines: typeof differing) =>
		describeUnits(lines.map((line) => ({ units: Math.abs(line.diff), soldBy: line.soldBy })));
	const priced = differing.every((line) => line.value !== null);
	const valueOf = (lines: typeof differing) =>
		roundMoney(lines.reduce((sum, line) => sum + (line.value as number), 0));
	const cost = (lines: typeof differing) => (priced ? ` (${formatRupees(Math.abs(valueOf(lines)))} at cost)` : '');
	let text = `${input.who} ${input.verb} count ${count.number} (${count.label}), ${istStamp(input.at)}: ${plural(counted, 'SKU', 'SKUs')} counted`;
	if (!differing.length) text += `, no differences${input.verb === 'posted' ? '; nothing adjusted' : ''}.`;
	else {
		const short = differing.filter((line) => line.diff < 0);
		const over = differing.filter((line) => line.diff > 0);
		const parts = [
			...(short.length ? [`short ${units(short)}${cost(short)}`] : []),
			...(over.length ? [`over ${units(over)}${cost(over)}`] : []),
		];
		const pieces = differing.filter((l) => l.soldBy === 'piece').reduce((sum, l) => sum + l.diff, 0);
		const tenths = differing.filter((l) => l.soldBy === 'metre').reduce((sum, l) => sum + l.diff, 0);
		const net = [
			...(pieces || !tenths ? [`${signed(pieces)} ${Math.abs(pieces) === 1 ? 'piece' : 'pieces'}`] : []),
			...(tenths ? [`${tenths > 0 ? '+' : '−'}${formatQuantity(Math.abs(tenths), 'metre')}`] : []),
		].join(' and ');
		const netValue = valueOf(differing);
		const netCost = priced
			? `, ${netValue > 0 ? '+' : netValue < 0 ? '−' : ''}${formatRupees(Math.abs(netValue))} at cost`
			: '';
		text += `, ${plural(differing.length, 'differs', 'differ')}: ${parts.join(', ')}; net ${net}${netCost}.`;
	}
	if (input.posting)
		text += ` Stock adjustment ${input.posting.adjustmentNumber}${input.posting.journalNumbers.length ? `, ${plural(input.posting.journalNumbers.length, 'journal', 'journals')} ${input.posting.journalNumbers.join(', ')}` : ''}${input.posting.itcReversedINR ? `; input tax reversed ${formatRupees(input.posting.itcReversedINR)} (s.17(5)(h))` : ''}.`;
	if (input.notCounted)
		text += ` ${plural(input.notCounted, 'item', 'items')} not counted ${input.notCounted === 1 ? 'stays as it is' : 'stay as they are'}.`;
	text += ` Counted by ${count.counterNames.join(', ') || 'the person posting'}${input.approver ? `; approved by ${input.approver}` : ''}.`;
	if (input.selfApproved) text += ' Self-approved.';
	return text;
}
