import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	AdjustmentOutcome,
	AdjustmentPreview,
	AdjustmentRequest,
	AdjustmentResult,
	InventoryReasonCode,
	StockAdjustmentWrite,
	StockHistoryRow,
	StockHold,
	StockHoldListQuery,
	StockListQuery,
	StockListResponse,
	StockPlace,
	StockListRow,
	StockVariantDetail,
} from '@saha-textile/contracts';
import {
	type AdjustmentRequestRepository,
	type LocationUsePort,
	type PurchaseEntryRepository,
	type PurchaseOrderRepository,
	roundMoney,
	type StockHoldRecord,
	type StockHoldRepository,
	type StockItemFacts,
	type StockLayerRow,
	StockMovementRefusedError,
	type StockOutNoteRepository,
	type StockPlaceFilter,
	type StockReadRepository,
	addDays,
	adjustmentNeedsApproval,
	adjustmentRefusal,
	daysBetween,
	entryOutstanding,
	fifoDraw,
	formatQuantity,
	formatRupees,
	holdOverdue,
	oldestPieceDays,
	onHandValue,
	stockStatus,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	LOCATION_USE,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	STOCK_HOLD_REPOSITORY,
	STOCK_OUT_NOTE_REPOSITORY,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { NOTHING_OFF_SHELF, type OffShelf, offShelfAt } from './off-shelf';
import { PurchaseLocations } from './purchase-locations';
import { PurchasingSupport, actorOf, canSeeCost, holds, missing, refuse } from './purchasing-support';
import { StockAdjustmentBooks } from './stock-adjustment-books';
import { StockWriter } from './stock-writer';

export const REASON_WORDS: Record<InventoryReasonCode, string> = {
	damage: 'Damaged',
	lost_missing: 'Lost or missing',
	manual_recount_correction: 'Recount correction',
	supplier_shortage: 'Supplier shortage',
	return_restocked: 'Customer return restocked',
	return_not_restocked: 'Customer return not restocked',
	internal_use_sample: 'Internal use or sample',
	photoshoot_display_use: 'Photoshoot or display',
	system_migration_correction: 'System correction',
	other: 'Other',
};

export const HOLD_WORDS: Record<StockHoldRecord['reason'], string> = {
	waiting_for_supplier: 'Waiting for supplier',
	photoshoot: 'Photoshoot',
	store_display: 'Store display',
	quality_check: 'Quality check',
	exhibition: 'At an exhibition',
	with_a_tailor: 'With a tailor',
	damaged: 'Damaged (returned)',
	missing: 'Missing from the shelf',
};

/** Where a ledger row's document lives, for the history link (i02). */
const DOCUMENT_TYPES: Record<string, string> = {
	purchase_entry: 'purchase_entry',
	purchase_return: 'purchase_return',
	stock_adjustment: 'stock_adjustment',
	stock_count: 'stock_count',
	opening_stock: 'opening_stock',
	order: 'order',
};

const MS_DAY = 86_400_000;

/**
 * Stock screens (i01–i06): All stock, history, cost layers, Adjust with approvals (P2), held
 * stock, and the bell. Cost and value only go to people with `stock.cost` (P8).
 */
@Injectable()
export class StockService {
	constructor(
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holdsRepository: StockHoldRepository,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) private readonly requests: AdjustmentRequestRepository,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: PurchaseEntryRepository,
		@Inject(PURCHASE_ORDER_REPOSITORY) private readonly orders: PurchaseOrderRepository,
		private readonly writer: StockWriter,
		private readonly support: PurchasingSupport,
		/** D5: SA numbers and the books (accounts brief E1, E3). */
		@Optional() @Inject(StockAdjustmentBooks) private readonly adjustmentBooks: StockAdjustmentBooks | null = null,
		/** §1 (2026-12-07): an adjustment happens at one of the person's locations. */
		@Optional() @Inject(PurchaseLocations) private readonly places: PurchaseLocations | null = null,
		/** §2: a location's stock value at cost, from the cost layers kept there (as its own page counts it). */
		@Optional()
		@Inject(LOCATION_USE)
		private readonly use: Pick<LocationUsePort, 'stockValuePaise'> | null = null,
		/** Pieces off the shelf for orders: being checked on a stock-out note, or sold and waiting for their parcel. */
		@Optional()
		@Inject(STOCK_OUT_NOTE_REPOSITORY)
		private readonly notes: Pick<StockOutNoteRepository, 'openPieces' | 'invoicedAwaitingDispatch'> | null = null,
	) {}

	/** Pieces being checked and pieces sold and waiting for their parcel, per item (at one location when named). */
	offShelf(at: StockPlaceFilter | null): Promise<OffShelf> {
		return offShelfAt(this.notes, at?.locationId ?? null);
	}

	/**
	 * §1: where an adjustment happens: the location the change names (one the person works at that holds stock). A
	 * release, or a write-off of held pieces, happens where the hold is (§2; a hold made before locations is the default
	 * location's). A change that names neither is refused (`location_needed`; Users and Roles round 3: a new record
	 * needs one explicit location, never the header pill's). Without the locations kept, as written (the writer then
	 * uses the default stock location).
	 */
	private async placeFor(
		write: StockAdjustmentWrite,
		principal: AuthenticatedPrincipal | undefined,
		hold: StockHoldRecord | null = null,
	): Promise<string | null> {
		if (!this.places) return write.locationId;
		const named = hold ? (hold.locationId ?? (await this.places.defaultId())) : write.locationId;
		if (named) return (await this.places.place(named, principal, hold ? 'holdId' : 'locationId')).id;
		// Never a location nobody chose (the header pill, the person's first location): the change says where.
		throw refuse('location_needed', 'Choose the location this stock change is for.', 'locationId');
	}

	/**
	 * §2: an item's on hand, held and kept for orders where a change happens: that location's share of it (the whole
	 * item when no location is kept).
	 */
	private async stockWhere(
		fact: StockItemFacts,
		locationId: string | null,
	): Promise<{ onHand: number; held: number; reserved: number }> {
		if (!locationId) return { onHand: fact.onHand, held: fact.held, reserved: fact.reserved };
		const split = await this.writer.splitAt([fact], await this.writer.at(locationId));
		// One fact in, one split out.
		return split.get(fact.variantId) as { onHand: number; held: number; reserved: number };
	}

	/** §2–3: the stock screens' Location choice: every active location that holds stock, marked where the reader works. */
	async placesForStock(principal: AuthenticatedPrincipal | undefined): Promise<StockPlace[]> {
		return this.places ? this.places.forStock(principal) : [];
	}

	/** E1: a removal kept and held as damaged is a hold (still ours, nothing reversed); it never waits. */
	private normalized(write: StockAdjustmentWrite): StockAdjustmentWrite {
		return write.action === 'remove' && write.outcome === 'keptDamaged'
			? { ...write, action: 'hold', holdReason: 'damaged', reasonCode: null }
			: write;
	}

	/** D5: what a write-off or addition is (written off unless kept), for its number and the books. */
	private outcomeOf(write: StockAdjustmentWrite): AdjustmentOutcome | null {
		return write.action === 'remove' ? (write.outcome ?? 'writtenOff') : null;
	}

	/** List rows with value, last received and age, from each item's open layers (at one location: the layers there). */
	private async rows(
		facts: readonly StockItemFacts[],
		seeCost: boolean,
		at: StockPlaceFilter | null = null,
		off: OffShelf = NOTHING_OFF_SHELF,
	): Promise<StockListRow[]> {
		const today = this.support.today();
		const heldIds = facts.filter((fact) => fact.held > 0).map((fact) => fact.variantId);
		const [open, images, reasons] = await Promise.all([
			this.stock.openLayers(facts.map((fact) => fact.variantId)),
			this.support.thumbnails(facts.map((fact) => fact.galleryAssetId)),
			heldIds.length
				? at
					? this.holdsRepository.openByReason(heldIds, at)
					: this.holdsRepository.openByReason(heldIds)
				: Promise.resolve([]),
		]);
		const layers = at ? await this.writer.layersAt(open, at.locationId) : open;
		const byVariant = new Map<string, StockLayerRow[]>();
		for (const layer of layers) byVariant.set(layer.variantId, [...(byVariant.get(layer.variantId) ?? []), layer]);
		return facts.map((fact) => {
			const own = byVariant.get(fact.variantId) ?? [];
			const free = fact.onHand - fact.held - fact.reserved;
			const lastReceived = own.reduce<string | null>(
				(latest, layer) => (!latest || layer.receivedAt > latest ? layer.receivedAt : latest),
				null,
			);
			return {
				productId: fact.productId,
				variantId: fact.variantId,
				sku: fact.sku,
				title: fact.title['en'] ?? fact.sku,
				optionsLabel: fact.optionsLabel,
				imageUrl: fact.galleryAssetId ? (images.get(fact.galleryAssetId) ?? null) : null,
				categoryName: fact.categoryName,
				soldBy: fact.soldBy,
				onHand: fact.onHand,
				held: fact.held,
				inOrders: fact.reserved,
				freeToSell: free,
				lowStockLevel: fact.lowStockLevel,
				status: stockStatus({ free, lowLevel: fact.lowStockLevel, madeToOrder: fact.madeToOrder }),
				valueAtCostINR: seeCost ? onHandValue(own, fact.onHand).valueINR : null,
				lastReceivedOn: lastReceived ? lastReceived.slice(0, 10) : null,
				lastReceivedDays: lastReceived ? Math.max(0, daysBetween(lastReceived.slice(0, 10), today)) : null,
				oldestPieceDays: oldestPieceDays(own, today),
				beingChecked: off.checking.get(fact.variantId) ?? 0,
				soldToShip: off.sold.get(fact.variantId) ?? 0,
				heldBy: reasons
					.filter((row) => row.variantId === fact.variantId)
					.map((row) => ({ reason: row.reason, quantity: row.quantity })),
			};
		});
	}

	/**
	 * §2–3 (brief "Locations, refunds and money from abroad", approved 2026-12-07): whose stock All Stock shows. Without
	 * the locations kept, the company's, and the reader works everywhere.
	 */
	private async viewOf(locationId: string | null, principal: AuthenticatedPrincipal | undefined) {
		return this.places
			? this.places.stockView(locationId, principal)
			: { at: null, inReach: true, everywhere: true, reach: [] as string[], home: null };
	}

	/** §2: a location's stock value at cost, from the cost layers kept there; null when that can't be read. */
	private async valueAt(at: StockPlaceFilter): Promise<number | null> {
		return this.use ? (await this.use.stockValuePaise(at.locationId, at.orUnplaced)) / 100 : null;
	}

	/**
	 * i01: All stock with its tiles; for one location (§2), every figure, tile, filter and count is that location's.
	 * Quantities are open to everyone who may see stock; value at cost only to those who may see cost, at a location
	 * they work at (on All locations, only to someone who works at every one).
	 */
	async list(query: StockListQuery, principal: AuthenticatedPrincipal | undefined): Promise<StockListResponse> {
		const view = await this.viewOf(query.locationId ?? null, principal);
		const at = view.at;
		const seeCost = canSeeCost(principal) && (at ? view.inReach : view.everywhere);
		const today = this.support.today();
		const olderThan = new Date(Date.parse(`${today}T00:00:00+05:30`) - 180 * MS_DAY).toISOString();
		const since = new Date(Date.now() - 30 * MS_DAY).toISOString();
		const { locationId: _locationId, ...filter } = query;
		const off = await this.offShelf(at);
		const [page, totals, sold, waiting, value] = await Promise.all([
			this.stock.list({ ...filter, olderThan, sold: [...off.sold.keys()], ...(at ? { at } : {}) }),
			at ? this.stock.totals(at) : this.stock.totals(),
			at ? this.stock.soldSince(null, since, at.locationId) : this.stock.soldSince(null, since),
			this.holdsRepository.open({ reason: 'waiting_for_supplier', page: 1, pageSize: 1, ...(at ? { at } : {}) }),
			!seeCost
				? Promise.resolve(null)
				: at
					? this.valueAt(at)
					: this.stock
							.valuationAsOf(new Date().toISOString())
							.then((rows) => Math.round(rows.reduce((sum, row) => sum + row.valueINR * 100, 0)) / 100),
		]);
		const soldFacts = [...(await this.stock.items([...sold.keys()])).values()];
		const split = at ? await this.writer.splitAt(soldFacts, at) : null;
		const soldOut = soldFacts.filter((fact) => {
			const here = split?.get(fact.variantId) ?? fact;
			return fact.tracked && !fact.madeToOrder && here.onHand - here.held <= 0;
		}).length;
		return {
			items: await this.rows(page.items, seeCost, at, off),
			total: page.total,
			counts: {
				...page.counts,
				// Pieces, as the button says them; a cut of fabric counts as one.
				soldToShip: off.sold.size
					? page.sold.reduce((sum, row) => sum + (row.metre ? 1 : (off.sold.get(row.variantId) ?? 0)), 0)
					: 0,
			},
			scope: { locationId: at?.locationId ?? null, inReach: view.inReach, seesCost: seeCost },
			tiles: {
				valueAtCostINR: value,
				pieces: totals.pieces,
				metresTenths: totals.metresTenths,
				low: totals.low,
				out: totals.out,
				outSoldLast30Days: soldOut,
				held: totals.held,
				heldWaitingForSupplier: waiting.counts['waiting_for_supplier'] ?? 0,
			},
		};
	}

	/**
	 * i02 + i03: one item's movements, linked to their documents, and its cost layers. §2: cost only for the reader's
	 * own locations: someone who doesn't work at every location sees the layers at theirs, and no company value.
	 */
	async detail(
		variantId: string,
		page: { page: number; pageSize: number },
		principal: AuthenticatedPrincipal | undefined,
	): Promise<StockVariantDetail> {
		const view = await this.viewOf(null, principal);
		const seeCost = canSeeCost(principal);
		const fact = (await this.stock.items([variantId])).get(variantId);
		if (!fact) throw missing('Item');
		const [rows, ledger, every] = await Promise.all([
			this.rows([fact], seeCost && view.everywhere, null, await this.offShelf(null)),
			this.stock.ledger({ variantId, page: page.page, pageSize: page.pageSize }),
			seeCost ? this.stock.layersOf(variantId) : Promise.resolve([]),
		]);
		const layers = view.everywhere
			? every
			: every.filter((layer) => view.reach.includes(String(layer.locationId ?? view.home)));
		// One fact in, one row out.
		const row = rows[0] as StockListRow;
		const names = await this.support.names(
			ledger.items.flatMap((entry) => [entry.actorUserId, entry.approverUserId]),
		);
		const history: StockHistoryRow[] = ledger.items.map((entry) => ({
			id: entry.id,
			at: entry.createdAt,
			source: entry.source as StockHistoryRow['source'],
			reasonCode: entry.reasonCode as StockHistoryRow['reasonCode'],
			documentType: entry.referenceType ? (DOCUMENT_TYPES[entry.referenceType] ?? entry.referenceType) : null,
			documentId: entry.referenceId,
			documentNumber: entry.referenceNumber,
			actorName: entry.actorUserId ? (names.get(entry.actorUserId) ?? 'Someone') : null,
			approverName: entry.approverUserId ? (names.get(entry.approverUserId) ?? 'Someone') : null,
			quantityDelta: entry.quantityDelta,
			heldDelta: entry.heldDelta,
			onHandAfter: entry.balanceAfter,
			heldAfter: entry.heldAfter,
			note: entry.note,
		}));
		const open = layers
			.filter((layer) => layer.quantityRemaining > 0)
			.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
		return {
			row,
			barcode: fact.barcode,
			history,
			historyTotal: ledger.total,
			layers: seeCost
				? layers
						.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
						.map((layer) => ({
							id: layer.id,
							receivedAt: layer.receivedAt,
							sourceType: layer.sourceType,
							sourceNumber: layer.sourceNumber,
							quantityReceived: layer.quantityReceived,
							quantityRemaining: layer.quantityRemaining,
							unitCostINR:
								fact.soldBy === 'metre'
									? Math.round(layer.unitCostINR * 10 * 10_000) / 10_000
									: layer.unitCostINR,
							valueRemainingINR: roundMoney(layer.quantityRemaining * layer.unitCostINR),
							sellsNext: open[0]?.id === layer.id,
						}))
				: null,
			costBreakdown:
				seeCost && view.everywhere ? fifoDraw(open, fact.onHand, fact.soldBy).breakdown || null : null,
		};
	}

	private async holdFor(write: StockAdjustmentWrite, fact: StockItemFacts): Promise<StockHoldRecord | null> {
		if (!write.holdId) return null;
		const hold = await this.holdsRepository.findById(write.holdId);
		if (!hold || hold.variantId !== fact.variantId)
			throw refuse('hold_not_found', 'That hold is not on this item.', 'holdId');
		return hold;
	}

	/** i04: what the change would do, whether it needs approval, and why it cannot happen, before Save. */
	async preview(
		input: StockAdjustmentWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<AdjustmentPreview> {
		const write = this.normalized(input);
		const fact = await this.writer.facts(write.variantId);
		const hold = await this.holdFor(write, fact);
		const locationId = await this.placeFor(write, principal, hold);
		// §2: the change happens at one location, so it is judged on that location's stock.
		const here = await this.stockWhere(fact, locationId);
		const refusal = adjustmentRefusal({
			action: write.action,
			quantity: write.quantity,
			facts: here,
			soldBy: fact.soldBy,
			hold: hold ? { quantity: hold.quantity, status: hold.status } : null,
			tracked: fact.tracked,
		});
		const draw = write.action === 'remove' ? await this.writer.valueOf(fact, write.quantity, locationId) : null;
		const onHandAfter =
			here.onHand + (write.action === 'remove' ? -write.quantity : write.action === 'add' ? write.quantity : 0);
		const heldAfter =
			here.held +
			(write.action === 'hold'
				? write.quantity
				: write.action === 'release' || (write.action === 'remove' && hold)
					? -write.quantity
					: 0);
		return {
			onHandAfter,
			heldAfter,
			freeAfter: onHandAfter - heldAfter,
			valueAtCostINR: canSeeCost(principal) && draw ? draw.valueINR : null,
			costBreakdown: canSeeCost(principal) && draw ? draw.breakdown || null : null,
			needsApproval: adjustmentNeedsApproval(write.action, holds(principal, 'stock.approve')),
			refusal,
			posting:
				this.adjustmentBooks && (write.action === 'remove' || write.action === 'add')
					? await this.adjustmentBooks
							.preview({
								id: '',
								action: write.action,
								quantity: write.quantity,
								reasonCode: write.reasonCode,
								outcome: this.outcomeOf(write),
								hsnCode: fact.hsnCode,
								valueINR: draw?.valueINR ?? 0,
								layers: draw?.layers,
								locationId,
							})
							// The tax on the cost shows only to those who may see cost.
							.then((posting) => (canSeeCost(principal) ? posting : { ...posting, itcINR: null }))
					: null,
		};
	}

	/** One sentence for a write-off or addition, as the audit row and the approvals queue read it. */
	private describe(
		fact: StockItemFacts,
		write: Pick<StockAdjustmentWrite, 'action' | 'quantity' | 'reasonCode' | 'note' | 'photoAssetIds'>,
		valueINR: number | null,
	): string {
		const what = write.action === 'remove' ? 'write off' : 'add';
		const reason = write.reasonCode ? REASON_WORDS[write.reasonCode] : '';
		const photos = write.photoAssetIds.length
			? ` ${write.photoAssetIds.length} photo${write.photoAssetIds.length === 1 ? '' : 's'}.`
			: '';
		return `${what} ${formatQuantity(write.quantity, fact.soldBy)} × ${fact.sku} (${reason}${valueINR !== null ? `, ${formatRupees(valueINR)} at cost` : ''}): "${write.note}"${photos}`;
	}

	/**
	 * i04/i04B: a write-off or addition by someone with Approve write-offs applies at once and is
	 * logged as self-approved; anyone else raises a request that waits (P2). Holds and releases
	 * never wait. A repeated press of Save (same request key) returns the first result.
	 */
	async adjust(
		input: StockAdjustmentWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<AdjustmentResult> {
		const write = this.normalized(input);
		const actor = actorOf(principal);
		const previous = await this.requests.findByRequestKey(write.requestKey);
		if (previous) {
			const fact = await this.writer.facts(previous.variantId ?? write.variantId);
			return {
				outcome: previous.status === 'pending' ? 'requested' : 'applied',
				request: previous,
				onHandAfter: fact.onHand,
				heldAfter: fact.held,
			};
		}
		const fact = await this.writer.facts(write.variantId);
		const hold = await this.holdFor(write, fact);
		const locationId = await this.placeFor(write, principal, hold);
		const refusal = adjustmentRefusal({
			action: write.action,
			quantity: write.quantity,
			facts: await this.stockWhere(fact, locationId),
			soldBy: fact.soldBy,
			hold: hold ? { quantity: hold.quantity, status: hold.status } : null,
			tracked: fact.tracked,
		});
		if (refusal) throw refuse('adjustment_refused', refusal, 'quantity');
		const canApprove = holds(principal, 'stock.approve');
		const name = await this.support.nameOf(actor);
		const now = new Date().toISOString();
		const images = await this.support.thumbnails([fact.galleryAssetId]);
		const draw = write.action === 'remove' ? await this.writer.valueOf(fact, write.quantity, locationId) : null;

		const base: AdjustmentRequest = {
			id: `adj_${randomUUID()}`,
			kind: 'adjustment',
			variantId: fact.variantId,
			productId: fact.productId,
			sku: fact.sku,
			title: fact.title['en'] ?? fact.sku,
			imageUrl: fact.galleryAssetId ? (images.get(fact.galleryAssetId) ?? null) : null,
			soldBy: fact.soldBy,
			action: write.action === 'remove' || write.action === 'add' ? write.action : null,
			quantity: write.quantity,
			reasonCode: write.reasonCode,
			holdId: write.holdId,
			note: write.note,
			photoAssetIds: write.photoAssetIds,
			valueAtCostINR: draw?.valueINR ?? null,
			costBreakdown: draw?.breakdown || null,
			countId: null,
			countNumber: null,
			countSummary: null,
			status: 'pending',
			requestedBy: actor,
			requestedByName: name,
			requestedAt: now,
			decidedBy: null,
			decidedByName: null,
			decidedAt: null,
			rejectReason: null,
			selfApproved: false,
			outcome: this.outcomeOf(write),
			locationId,
		};

		if (adjustmentNeedsApproval(write.action, canApprove)) {
			await this.requests.save(base, write.requestKey);
			await this.support.record({
				actor,
				action: 'stock.adjustment.request',
				entityType: 'stock_adjustment',
				entityId: base.id,
				text: `${name} asked to ${this.describe(fact, write, draw?.valueINR ?? null)}`,
				facts: { variantId: fact.variantId, sku: fact.sku },
			});
			return { outcome: 'requested', request: base, onHandAfter: fact.onHand, heldAfter: fact.held };
		}

		const applied: AdjustmentRequest = {
			...base,
			status: 'applied',
			decidedBy: actor,
			decidedByName: name,
			decidedAt: now,
			selfApproved: write.action === 'remove' || write.action === 'add',
		};
		const result = await this.support
			.inTransaction(async (context) => {
				// D5: a write-off or addition takes its SA number and goes to the books with it (E1, E3).
				const books = write.action === 'remove' || write.action === 'add' ? this.adjustmentBooks : null;
				// The register of issued numbers names the adjustment the number is on, and who took it.
				const number = books
					? await books.number(context, new Date(), {
							holder: { kind: 'stockAdjustment', id: applied.id },
							by: actor,
						})
					: null;
				const done = await this.writer.apply(
					{
						variantId: fact.variantId,
						action: write.action,
						quantity: write.quantity,
						reasonCode: write.reasonCode,
						holdReason: write.holdReason,
						holdId: write.holdId,
						note: write.note,
						referenceType: 'stock_adjustment',
						referenceId: applied.id,
						referenceNumber: number,
						actor,
						approver: write.action === 'remove' || write.action === 'add' ? actor : null,
						source: 'manual_adjustment',
						locationId,
					},
					context,
				);
				const posting =
					books && (write.action === 'remove' || write.action === 'add')
						? await books.posted(
								{
									id: applied.id,
									action: write.action,
									quantity: write.quantity,
									reasonCode: write.reasonCode,
									outcome: this.outcomeOf(write),
									hsnCode: fact.hsnCode,
									valueINR: done.valueINR,
									layers: done.layers,
									locationId: done.locationId,
								},
								number as string,
								context,
								actor,
							)
						: undefined;
				const record = {
					...applied,
					holdId: done.holdId,
					valueAtCostINR: write.action === 'remove' ? done.valueINR : applied.valueAtCostINR,
					...posting,
					applied: { onHandBefore: done.onHandBefore, onHandAfter: done.onHandAfter, layers: done.layers },
				};
				await this.requests.save(record, write.requestKey, context);
				const freeBefore = done.onHandBefore - done.heldBefore;
				const freeAfter = done.onHandAfter - done.heldAfter;
				const text =
					write.action === 'hold'
						? `${name} moved ${formatQuantity(write.quantity, fact.soldBy)} × ${fact.sku} to held (${HOLD_WORDS[write.holdReason ?? 'quality_check']}): "${write.note}" Free to sell ${formatQuantity(freeBefore, fact.soldBy)} → ${formatQuantity(freeAfter, fact.soldBy)}.`
						: write.action === 'release'
							? `${name} released ${formatQuantity(write.quantity, fact.soldBy)} × ${fact.sku} from held${write.note ? `: "${write.note}"` : '.'} Free to sell ${formatQuantity(freeBefore, fact.soldBy)} → ${formatQuantity(freeAfter, fact.soldBy)}.`
							: `${name} ${write.action === 'remove' ? 'wrote off' : 'added'} ${this.describe(fact, write, write.action === 'remove' ? done.valueINR : null).replace(/^(write off|add) /, '')} Self-approved. Stock ${formatQuantity(done.onHandBefore, fact.soldBy)} → ${formatQuantity(done.onHandAfter, fact.soldBy)}.`;
				await this.support.record(
					{
						actor,
						action: `stock.${write.action}`,
						entityType: 'stock_adjustment',
						entityId: applied.id,
						text,
						facts: { variantId: fact.variantId, sku: fact.sku },
					},
					context,
				);
				return { record, done };
			})
			.catch((error: unknown) => {
				if (error instanceof StockMovementRefusedError) {
					throw refuse('stock_moved_meanwhile', 'Stock changed while saving. Reload and try again.');
				}
				throw error;
			});
		await this.writer.refreshShop([fact.productId]);
		return {
			outcome: 'applied',
			request: result.record,
			onHandAfter: result.done.onHandAfter,
			heldAfter: result.done.heldAfter,
		};
	}

	/**
	 * i06: held pieces by reason, with a reminder once they pass the setting (21 days). Part 7 (locations brief §8, 8.2,
	 * approved 7 Dec 2026): for one location, as All Stock's Location choice; `scope.inReach` false shows view only.
	 */
	async heldList(query: StockHoldListQuery, principal?: AuthenticatedPrincipal) {
		const view = await this.viewOf(query.locationId ?? null, principal);
		const settings = await this.support.settings();
		const today = this.support.today();
		const variantIds = query.q
			? [...(await this.stock.search(query.q, 50)).map((fact) => fact.variantId)]
			: undefined;
		const page = await this.holdsRepository.open({
			reason: query.reason,
			page: query.page,
			pageSize: query.pageSize,
			variantIds,
			...(view.at ? { at: view.at } : {}),
		});
		const facts = await this.stock.items(page.items.map((hold) => hold.variantId));
		const [names, images] = await Promise.all([
			this.support.names(page.items.map((hold) => hold.byId)),
			this.support.thumbnails([...facts.values()].map((fact) => fact.galleryAssetId)),
		]);
		const items: StockHold[] = page.items.map((hold) => {
			const fact = facts.get(hold.variantId);
			return {
				id: hold.id,
				variantId: hold.variantId,
				productId: hold.productId,
				sku: fact?.sku ?? hold.variantId,
				title: fact?.title['en'] ?? '',
				optionsLabel: fact?.optionsLabel ?? '',
				imageUrl: fact?.galleryAssetId ? (images.get(fact.galleryAssetId) ?? null) : null,
				soldBy: fact?.soldBy ?? 'piece',
				quantity: hold.quantity,
				reason: hold.reason,
				note: hold.note,
				since: hold.since,
				byName: hold.byId ? (names.get(hold.byId) ?? 'Someone') : null,
				status: hold.status,
				overdue: holdOverdue(hold.since, today, settings.heldReminderDays),
			};
		});
		return {
			items,
			total: page.total,
			counts: page.counts,
			reminderDays: settings.heldReminderDays,
			scope: { locationId: view.at?.locationId ?? null, inReach: view.inReach },
		};
	}

	/** Open holds on one item (the Adjust window's release list); §2: at one location when named. */
	async holdsOf(variantId: string, locationId: string | null = null) {
		return locationId
			? this.holdsRepository.openForVariant(variantId, await this.writer.at(locationId))
			: this.holdsRepository.openForVariant(variantId);
	}

	/**
	 * The bell and the Stock menu badge: approvals waiting (for approvers), decisions on my own
	 * requests not opened yet, my late orders, bills near the input-credit limit, held pieces past
	 * the reminder.
	 */
	async alerts(principal: AuthenticatedPrincipal | undefined) {
		const actor = actorOf(principal);
		const settings = await this.support.settings();
		const today = this.support.today();
		const [pending, decisions, late, open, held] = await Promise.all([
			holds(principal, 'stock.approve') ? this.requests.pendingCount() : Promise.resolve(0),
			actor ? this.requests.unseenDecisions(actor) : Promise.resolve([]),
			holds(principal, 'purchase_order.index')
				? this.orders.list({ filter: 'late', page: 1, pageSize: 50, today })
				: Promise.resolve(null),
			holds(principal, 'purchase.index') ? this.entries.openPayables() : Promise.resolve([]),
			holds(principal, 'stock.index')
				? this.holdsRepository.open({ page: 1, pageSize: 200 })
				: Promise.resolve(null),
		]);
		const limit = addDays(today, -settings.unpaidAlertDays);
		const nearLimit = open.filter((entry) => entry.billDate <= limit && entryOutstanding(entry) > 0.005);
		return {
			pendingApprovals: pending,
			decisions: decisions.map((request) => ({
				id: request.id,
				kind: request.kind,
				action: request.action,
				variantId: request.variantId,
				countId: request.countId,
				countNumber: request.countNumber,
				status: request.status,
				sku: request.sku,
				quantity: request.quantity,
				soldBy: request.soldBy,
				decidedByName: request.decidedByName,
				rejectReason: request.rejectReason,
			})),
			lateOrders: (late?.items ?? [])
				.filter((order) => order.createdBy === actor)
				.map((order) => ({
					id: order.id,
					number: order.number,
					supplierName: order.supplierName,
					expectedBy: order.expectedBy,
				})),
			billsNearCreditLimit: nearLimit.map((entry) => ({
				id: entry.id,
				number: entry.number,
				supplierName: entry.supplierName,
				days: daysBetween(entry.billDate, today),
			})),
			heldOverdue: (held?.items ?? []).filter((hold) => holdOverdue(hold.since, today, settings.heldReminderDays))
				.length,
		};
	}

	async markSeen(ids: readonly string[], principal: AuthenticatedPrincipal | undefined): Promise<void> {
		const actor = actorOf(principal);
		if (actor) await this.requests.markSeen(actor, ids);
	}
}
