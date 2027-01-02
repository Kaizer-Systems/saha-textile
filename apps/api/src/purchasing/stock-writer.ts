import { randomUUID } from 'node:crypto';

import { type BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import type { AdjustmentLayer, InventoryReasonCode } from '@saha-textile/contracts';
import {
	type InventoryCostLayerRepository,
	type LocationRepository,
	roundMoney,
	type StockHoldRecord,
	type StockHoldRepository,
	type StockItemFacts,
	type StockLayerRow,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockPlaceFilter,
	type StockReadRepository,
	type TransactionContext,
	defaultStockLocation,
	fifoDraw,
	holdShort,
	latestKnownCostINR,
} from '@saha-textile/core-domain';

import {
	INVENTORY_COST_LAYER_REPOSITORY,
	LOCATION_REPOSITORY,
	STOCK_HOLD_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { missing, refuseProblem, stockShortHere } from './purchasing-support';

export interface StockChange {
	variantId: string;
	action: 'remove' | 'add' | 'hold' | 'release';
	quantity: number;
	reasonCode: InventoryReasonCode | null;
	holdReason: StockHoldRecord['reason'] | null;
	holdId: string | null;
	note: string;
	/** The adjustment request or count this change belongs to (the ledger links to it). */
	referenceType: 'stock_adjustment' | 'stock_count';
	referenceId: string;
	referenceNumber: string | null;
	actor: string | null;
	approver: string | null;
	/** A count correction is its own movement source; everything else is a manual adjustment. */
	source: 'manual_adjustment' | 'stock_count';
	/** Pieces added back by a reversal come in at the cost they left at, not the latest known cost (D5). */
	unitCostINR?: number | null;
	/** The number of the adjustment that added the pieces a removal takes out again: they leave the layer it made. */
	madeBy?: string | null;
	/** The rate the input tax on pieces added was taken at, 0 when none was; left out, their HSN's rate on their day. */
	inputTaxRatePct?: number;
	/**
	 * Brief 25 SC1: a count of one location corrects that location's stock; else the default location. A write-off or
	 * addition happens at its own location (brief "Locations, refunds and money from abroad" §1, 2026-12-07).
	 */
	locationId?: string | null;
	/**
	 * Audit V-11 / A-27: the day the books date the change by (a count's differences booked to the closing year: that
	 * year's last day). The stock move, the layer it makes and the draws it takes carry it; left out, today in India.
	 */
	on?: string;
}

export interface StockChangeResult {
	onHandBefore: number;
	heldBefore: number;
	onHandAfter: number;
	heldAfter: number;
	valueINR: number;
	breakdown: string;
	holdId: string | null;
	/** The cost layers drawn (a removal, oldest first) or made (an addition); none for holds (E3). */
	layers: AdjustmentLayer[];
	/** The same layers by id, with what each gave or got, so the change can be turned round exactly. */
	touched: { layerId: string; quantity: number }[];
	/** Where the stock changed: the change's own location, else the default stock location (§1). */
	locationId: string | null;
}

/**
 * Applies one stock change inside a transaction: the guarded movement, the cost layers it draws
 * (write-offs come out oldest-first, FIFO) or adds (found pieces at the latest known cost), and
 * the hold it opens, shrinks or closes. Callers decide whether the change may happen (approval,
 * refusals); this only makes it happen, all or nothing.
 */
@Injectable()
export class StockWriter {
	constructor(
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(STOCK_MOVEMENT) private readonly movement: StockMovementPort,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY) private readonly layers: InventoryCostLayerRepository,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: StockHoldRepository,
		/** §1: where a change names no location, the default stock location; without it, stock stays unplaced. */
		@Optional()
		@Inject(LOCATION_REPOSITORY)
		private readonly locations: Pick<LocationRepository, 'list'> | null = null,
	) {}

	/** The default stock location, or null (no locations kept: stock stays unplaced). */
	private async home(): Promise<string | null> {
		return this.locations ? defaultStockLocation(await this.locations.list()) : null;
	}

	/** §1: where a change happens: its own location, else the default stock location. */
	async placeOf(locationId: string | null | undefined): Promise<string | null> {
		return locationId ?? (await this.home());
	}

	/**
	 * §1: the cost layers at one location (left out: the default stock location's). Layers placed before locations
	 * count as the default location's (F4), as transfers draw them.
	 */
	async layersAt<T extends { locationId?: string | null }>(
		layers: readonly T[],
		locationId: string | null | undefined,
	): Promise<T[]> {
		const home = await this.home();
		const here = locationId ?? home;
		return layers.filter((layer) => (layer.locationId ?? home) === here);
	}

	async facts(variantId: string): Promise<StockItemFacts> {
		const fact = (await this.stock.items([variantId])).get(variantId);
		if (!fact) throw missing('Item');
		return fact;
	}

	holdById(id: string) {
		return this.holds.findById(id);
	}

	/**
	 * The value of `quantity` units at cost and the sentence for it ("1 at ₹8,600 + 1 at ₹9,295.61"), drawn oldest first
	 * from the layers at the change's location (§1: never another location's pieces). With `madeBy`, only from the layer
	 * that adjustment made; one that no longer holds them all refuses, as pieces that have left the stock do.
	 */
	async valueOf(
		fact: StockItemFacts,
		quantity: number,
		locationId: string | null = null,
		madeBy: string | null = null,
	) {
		const here = await this.layersAt(await this.stock.openLayers([fact.variantId]), locationId);
		const own = (layer: StockLayerRow) => layer.sourceType === 'manual_adjustment' && layer.sourceNumber === madeBy;
		const open = madeBy ? here.filter(own) : here;
		const draw = fifoDraw(open, quantity, fact.soldBy);
		if (madeBy && draw.uncosted) throw new StockMovementRefusedError(fact.variantId);
		const sources = new Map(open.map((layer) => [layer.id, layer.sourceNumber]));
		// Every part is drawn from one of these open layers.
		const layers = draw.parts.map((part) => ({
			quantity: part.quantity,
			unitCostINR: part.unitCostINR,
			source: sources.get(part.layerId) as string | null,
			// Audit R-04: what a loss takes the input tax back at.
			receivedAt: part.receivedAt,
			inputTaxRatePct: part.inputTaxRatePct,
		}));
		return { ...draw, layers };
	}

	/** §2: how a read keeps to one location: the default location also holds what was placed before locations. */
	async at(locationId: string): Promise<StockPlaceFilter> {
		return { locationId, orUnplaced: locationId === (await this.home()) };
	}

	/**
	 * §2 (brief "Locations, refunds and money from abroad", 2026-12-07): each item's on hand, held and kept for orders
	 * at one location; an item with no split yet is all the default location's.
	 */
	async splitAt(
		facts: readonly StockItemFacts[],
		at: StockPlaceFilter,
	): Promise<Map<string, { onHand: number; held: number; reserved: number }>> {
		const rows = await this.movement.locationStock(facts.map((fact) => fact.variantId));
		const placed = new Set(rows.map((row) => row.variantId));
		return new Map(
			facts.map((fact) => {
				const row = rows.find((r) => r.variantId === fact.variantId && r.locationId === at.locationId);
				const unplaced = at.orUnplaced && !placed.has(fact.variantId);
				return [
					fact.variantId,
					row
						? { onHand: row.onHand, held: row.held, reserved: row.reserved }
						: unplaced
							? { onHand: fact.onHand, held: fact.held, reserved: fact.reserved }
							: { onHand: 0, held: 0, reserved: 0 },
				];
			}),
		);
	}

	/**
	 * §2: an item's on hand, held and kept for orders where a change happens: that location's share of it (the whole
	 * item when no location is kept). Every change is judged on it, when it is asked for and when it is approved.
	 */
	async stockAt(
		fact: StockItemFacts,
		locationId: string | null,
	): Promise<{ onHand: number; held: number; reserved: number }> {
		if (!locationId) return { onHand: fact.onHand, held: fact.held, reserved: fact.reserved };
		const split = await this.splitAt([fact], await this.at(locationId));
		// One fact in, one split out.
		return split.get(fact.variantId) as { onHand: number; held: number; reserved: number };
	}

	/** A location's name, for a refusal's words; null when it is not known. */
	async placeName(locationId: string | null | undefined): Promise<string | null> {
		if (!locationId || !this.locations) return null;
		return (await this.locations.list()).find((location) => location.id === locationId)?.name ?? null;
	}

	/**
	 * The refusal for a change its place could not cover, saying how many are there now; null when the error is not a
	 * place's own refusal (the caller then says what it always said).
	 */
	async shortHere(
		error: StockMovementRefusedError,
		of: Pick<StockItemFacts, 'sku' | 'soldBy'>,
	): Promise<BadRequestException | null> {
		if (!error.here) return null;
		return stockShortHere({ ...of, place: await this.placeName(error.here.locationId), here: error.here });
	}

	/**
	 * An item's free pieces at every place together, less than nought when more is kept than there is. With a `context` it
	 * is read inside that transaction, so what is decided from it and the guarded movement after it judge the same moment;
	 * an item with no split by location yet is read from its own totals.
	 */
	async freeInAll(fact: StockItemFacts, context?: TransactionContext): Promise<number> {
		const rows = await this.movement.locationStock([fact.variantId], context);
		const parts = rows.length ? rows : [fact];
		return parts.reduce((sum, part) => sum + part.onHand - part.held - part.reserved, 0);
	}

	/** SC1: each variant's on-hand at one location (0 where it has none there). */
	async onHandAt(variantIds: readonly string[], locationId: string): Promise<Map<string, number>> {
		const rows = await this.movement.locationStock(variantIds);
		return new Map(rows.filter((row) => row.locationId === locationId).map((row) => [row.variantId, row.onHand]));
	}

	/**
	 * The hold a release or a held write-off takes its pieces from, read and judged in the step that takes them: another
	 * release, a write-off or a return to the supplier may have emptied it since the change was checked. None for a
	 * change that takes from no hold.
	 */
	private async holdFor(
		change: StockChange,
		fact: StockItemFacts,
		context: TransactionContext,
	): Promise<StockHoldRecord | null> {
		if (!change.holdId || (change.action !== 'release' && change.action !== 'remove')) return null;
		const hold = await this.holds.findById(change.holdId, context);
		const short = holdShort(hold, change.quantity, fact.soldBy);
		if (short) throw refuseProblem(short, 'quantity');
		return hold;
	}

	async apply(change: StockChange, context: TransactionContext): Promise<StockChangeResult> {
		const fact = await this.facts(change.variantId);
		const hold = await this.holdFor(change, fact, context);
		const here = await this.placeOf(change.locationId);
		const at = new Date().toISOString();
		let quantityDelta = 0;
		let heldDelta = 0;
		let holdId: string | null = change.holdId;
		let valueINR = 0;
		let breakdown = '';
		let layers: AdjustmentLayer[] = [];
		let touched: StockChangeResult['touched'] = [];

		if (change.action === 'remove') {
			quantityDelta = -change.quantity;
			// A held piece written off leaves held and on-hand together.
			if (change.holdId) heldDelta = -change.quantity;
			const draw = await this.valueOf(fact, change.quantity, here, change.madeBy);
			for (const part of draw.parts)
				await this.movement.consumeLayer(part.layerId, part.quantity, context, change.on);
			valueINR = draw.valueINR;
			breakdown = draw.breakdown;
			layers = draw.layers;
			touched = draw.parts.map((part) => ({ layerId: part.layerId, quantity: part.quantity }));
		} else if (change.action === 'add') {
			quantityDelta = change.quantity;
			// Found pieces carry the latest cost we know for the item, so stock value stays honest.
			const known = await this.stock.layersOf(change.variantId);
			const unitCostINR = change.unitCostINR ?? latestKnownCostINR(known);
			const layerId = `lay_${randomUUID()}`;
			await this.layers.createLayer(
				{
					id: layerId,
					variantId: change.variantId,
					purchaseInvoiceId: null,
					sourceType: 'manual_adjustment',
					sourceLineId: null,
					sourceNumber: change.referenceNumber,
					unitCostINR,
					quantityReceived: change.quantity,
					quantityRemaining: change.quantity,
					receivedAt: at,
					locationId: here,
					...(change.inputTaxRatePct === undefined ? {} : { inputTaxRatePct: change.inputTaxRatePct }),
				},
				context,
				change.on,
			);
			valueINR = roundMoney(change.quantity * unitCostINR);
			layers = [{ quantity: change.quantity, unitCostINR, source: change.referenceNumber }];
			touched = [{ layerId, quantity: change.quantity }];
		} else if (change.action === 'hold') {
			heldDelta = change.quantity;
		} else {
			heldDelta = -change.quantity;
		}

		const moved = await this.movement.move(
			{
				variantId: change.variantId,
				productId: fact.productId,
				quantityDelta,
				heldDelta,
				source: change.action === 'hold' ? 'hold' : change.action === 'release' ? 'release' : change.source,
				reasonCode: change.action === 'add' || change.action === 'remove' ? change.reasonCode : null,
				note: change.note || null,
				referenceType: change.referenceType,
				referenceId: change.referenceId,
				referenceNumber: change.referenceNumber,
				actorUserId: change.actor,
				approverUserId: change.approver,
				at,
				on: change.on,
				// The place's own row covers what leaves it (or is held there), in this transaction: what was read before it
				// may have changed since. Pieces put back or let go take nothing out, so nothing has to cover them.
				...(here
					? {
							locationId: here,
							...(change.action === 'remove' || change.action === 'hold' ? { guardLocation: true } : {}),
						}
					: {}),
			},
			context,
		);

		if (change.action === 'hold') {
			holdId = `hold_${randomUUID()}`;
			await this.holds.save(
				{
					id: holdId,
					variantId: change.variantId,
					productId: fact.productId,
					quantity: change.quantity,
					reason: change.holdReason ?? 'quality_check',
					note: change.note,
					since: at,
					byId: change.actor,
					status: 'open',
					closedAt: null,
					closedBy: null,
					entryId: null,
					// §2: held where the pieces are.
					...(here ? { locationId: here } : {}),
				},
				context,
			);
		} else if (hold) {
			const left = hold.quantity - change.quantity;
			await this.holds.save(
				left > 0
					? { ...hold, quantity: left }
					: {
							...hold,
							status: change.action === 'release' ? 'released' : 'written_off',
							closedAt: at,
							closedBy: change.actor,
						},
				context,
			);
		}

		return {
			onHandBefore: moved.onHandAfter - quantityDelta,
			heldBefore: moved.heldAfter - heldDelta,
			onHandAfter: moved.onHandAfter,
			heldAfter: moved.heldAfter,
			valueINR,
			breakdown,
			holdId,
			layers,
			touched,
			locationId: here,
		};
	}
}
