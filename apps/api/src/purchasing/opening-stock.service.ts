import { randomUUID } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { OpeningStockCheckResult, OpeningStockRow } from '@saha-textile/contracts';
import {
	type InventoryCostLayerRepository,
	type OpeningStockItem,
	type OpeningStockRecord,
	type OpeningStockRepository,
	type ProductRepository,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockItemFacts,
	type StockReadRepository,
	type TransactionContext,
	booksEve,
	classifyOpeningRow,
	dateProblem,
	describeUnits,
	formatRupees,
	openingReceivedAt,
	roundUnitCost,
} from '@saha-textile/core-domain';

import { DateRulesService } from '../date-rules/date-rules.service';
import { openingFacts } from '../date-rules/records-books';
import {
	INVENTORY_COST_LAYER_REPOSITORY,
	OPENING_STOCK_REPOSITORY,
	PRODUCT_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { OpeningStockDays } from './opening-stock-days';
import { PurchasingSupport, refuse } from './purchasing-support';
import { StockWriter } from './stock-writer';

/** What a load's paper says of an item, in English or else the first language its title has; without one, its SKU. */
export const openingItemOf = ({ sku, title, optionsLabel, soldBy }: StockItemFacts): OpeningStockItem => ({
	title: title['en'] ?? Object.values(title)[0] ?? sku,
	optionsLabel,
	soldBy,
});

/**
 * Opening stock (o01): the one-time load of what is already in the shop, with its cost, so value
 * is right from the first day. Once per SKU: an item that has ever had stock or a movement is
 * refused (use an adjustment). Posting stays off until every row is ready.
 *
 * A load stands on the day before the books start, whenever it is keyed: its stock movements and cost layers carry that
 * day, its number is of that day's year, and when the start moves they move with it (`OpeningStockDays`). It posts no
 * voucher, so neither "Books closed up to" nor a month's lock stops it; a first year that is closed does.
 */
@Injectable()
export class OpeningStockService {
	constructor(
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(OPENING_STOCK_REPOSITORY) private readonly loads: OpeningStockRepository,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY) private readonly layers: InventoryCostLayerRepository,
		@Inject(STOCK_MOVEMENT) private readonly movement: StockMovementPort,
		@Inject(DocumentNumbersService)
		private readonly numbers: Pick<DocumentNumbersService, 'issue' | 'preview'>,
		private readonly writer: StockWriter,
		private readonly support: PurchasingSupport,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		private readonly days: OpeningStockDays,
		/** The date rules: goods of a load came before the books started. */
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'limits'> | null = null,
	) {}

	async check(rows: readonly OpeningStockRow[]): Promise<OpeningStockCheckResult> {
		return this.checkAt(rows, await this.days.start());
	}

	private async checkAt(rows: readonly OpeningStockRow[], booksStartOn: string): Promise<OpeningStockCheckResult> {
		const skus = [...new Set(rows.map((row) => row.sku.trim()).filter(Boolean))];
		const facts = await this.stock.bySku(skus);
		const moved = await this.stock.withMovements([...facts.values()].map((fact) => fact.variantId));
		const seen = new Map<string, number>();
		const timesSeen = (sku: string) => seen.get(sku) ?? 0;
		for (const row of rows) seen.set(row.sku.trim(), timesSeen(row.sku.trim()) + 1);
		const on = booksEve(booksStartOn);
		const limits = await this.dates?.limits('openingStock.receivedOn', {
			person: null,
			record: openingFacts(booksStartOn),
		});
		const checked = rows.map((row) => {
			const fact = facts.get(row.sku.trim()) ?? null;
			const result = classifyOpeningRow({
				known: Boolean(fact) && fact?.productType !== 'bundle' && fact?.tracked !== false,
				soldBy: fact?.soldBy ?? null,
				quantity: row.quantity,
				unitCostINR: row.unitCostINR,
				hasStockOrMovements: fact ? moved.has(fact.variantId) : false,
				repeated: timesSeen(row.sku.trim()) > 1,
				receivedOnRefused: !!limits && !!row.receivedOn && !!dateProblem(row.receivedOn, limits),
			});
			return {
				...row,
				variantId: fact?.variantId ?? null,
				title: fact ? (fact.title['en'] ?? fact.sku) : null,
				soldBy: fact?.soldBy ?? null,
				result,
			};
		});
		const ready = checked.filter((row) => row.result === 'ready');
		return {
			rows: checked,
			counts: {
				ready: ready.length,
				readyPieces: ready.filter((row) => row.soldBy !== 'metre').reduce((sum, row) => sum + row.quantity, 0),
				readyTenths: ready
					.filter((row) => row.soldBy === 'metre')
					.reduce((sum, row) => sum + Math.round(row.quantity * 10), 0),
				costMissing: checked.filter((row) => row.result === 'cost_missing').length,
				unknownSku: checked.filter((row) => row.result === 'unknown_sku').length,
				alreadyHasStock: checked.filter((row) => row.result === 'already_has_stock').length,
				invalid: checked.filter((row) => ['quantity_invalid', 'date_invalid', 'repeated'].includes(row.result))
					.length,
			},
			on,
			nextNumber: await this.numbers.preview('openingStock', { date: on }),
		};
	}

	async post(
		rows: readonly OpeningStockRow[],
		requestKey: string,
		actor: string | null,
	): Promise<OpeningStockRecord> {
		const previous = await this.loads.findByRequestKey(requestKey);
		if (previous) return previous;
		const booksStartOn = await this.days.start();
		const checked = await this.checkAt(rows, booksStartOn);
		const notReady = checked.rows.filter((row) => row.result !== 'ready');
		if (notReady.length) {
			throw refuse(
				'rows_not_ready',
				`${notReady.length} row${notReady.length === 1 ? ' is' : 's are'} not ready. Fix or remove them first.`,
				null,
				{ count: notReady.length },
			);
		}
		const facts = await this.stock.bySku(checked.rows.map((row) => row.sku.trim()));
		const now = new Date().toISOString();
		// Audit F-05: the load is placed at the default stock location, on its layers and moves alike, rather than left
		// unplaced until something next places it (null while the business keeps no locations).
		const home = await this.writer.placeOf(null);

		const record = await this.support
			.inTransaction(async (context) => {
				// A copy of the books' start, which moves it in its own transaction (`OpeningStockDays.moveWith`).
				const { on } = checked;
				await this.days.hold(context, on);
				// The start the rows were judged by may have moved since, or its year been closed.
				if ((await this.days.start()) !== booksStartOn)
					throw refuse(
						'opening_start_moved',
						'The day the books start changed meanwhile. Check the rows again.',
					);
				const id = `os_${randomUUID()}`;
				// Kept as issued: a start moved later leaves the number in the year it was given in.
				const number = await this.numbers.issue(
					'openingStock',
					{ date: on, holder: { kind: 'openingStock', id }, by: actor },
					context,
				);
				const posted: OpeningStockRecord['rows'] = [];
				const kinds: Array<{ units: number; soldBy: 'piece' | 'metre' }> = [];
				for (const row of checked.rows) {
					const fact = facts.get(row.sku.trim());
					if (!fact)
						throw refuse('unknown_sku', `${row.sku} is not in the catalogue.`, String(row.row), {
							sku: row.sku,
						});
					const units = fact.soldBy === 'metre' ? Math.round(row.quantity * 10) : row.quantity;
					// Cost is typed per piece or per metre; layers hold it per stock unit. A ready row
					// always has its cost (the check refuses one without).
					const perUnit = roundUnitCost(Number(row.unitCostINR) / (fact.soldBy === 'metre' ? 10 : 1));
					const layerId = `lay_${randomUUID()}`;
					await this.layers.createLayer(
						{
							id: layerId,
							variantId: fact.variantId,
							purchaseInvoiceId: null,
							sourceType: 'opening_stock',
							sourceLineId: id,
							sourceNumber: number,
							unitCostINR: perUnit,
							quantityReceived: units,
							quantityRemaining: units,
							receivedAt: openingReceivedAt(row.receivedOn ?? on),
							locationId: home,
						},
						context,
						on,
					);
					await this.movement.move(
						{
							variantId: fact.variantId,
							productId: fact.productId,
							quantityDelta: units,
							heldDelta: 0,
							source: 'opening_stock',
							reasonCode: null,
							note: row.note || null,
							referenceType: 'opening_stock',
							referenceId: id,
							referenceNumber: number,
							actorUserId: actor,
							approverUserId: null,
							at: now,
							on,
							locationId: home,
						},
						context,
					);
					posted.push({
						variantId: fact.variantId,
						productId: fact.productId,
						sku: fact.sku,
						quantity: units,
						unitCostINR: perUnit,
						receivedOn: row.receivedOn,
						layerId,
						note: row.note,
						item: openingItemOf(fact),
					});
					kinds.push({ units, soldBy: fact.soldBy });
				}
				const totalValueINR =
					Math.round(posted.reduce((sum, row) => sum + row.quantity * row.unitCostINR * 100, 0)) / 100;
				const load: OpeningStockRecord = {
					id,
					number,
					requestKey,
					postedAt: now,
					postedBy: actor,
					on,
					rows: posted,
					totalUnits: posted.reduce((sum, row) => sum + row.quantity, 0),
					totalValueINR,
				};
				await this.loads.save(load, context);
				await this.addUnitsReceived(posted, context);
				const units = describeUnits(kinds);
				await this.support.record(
					{
						actor,
						action: 'stock.opening.post',
						entityType: 'opening_stock',
						entityId: id,
						text: `${await this.support.nameOf(actor)} posted opening stock ${number}: ${posted.length} SKUs, ${units}, ${formatRupees(totalValueINR)} at cost.`,
					},
					context,
				);
				return load;
			})
			.catch((error: unknown) => {
				if (error instanceof StockMovementRefusedError) {
					throw refuse('stock_moved_meanwhile', 'Stock changed while posting. Check the rows again.');
				}
				if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 11000) {
					throw refuse(
						'already_has_stock',
						'Some of these SKUs got opening stock meanwhile. Check the rows again.',
					);
				}
				throw error;
			});
		return record;
	}

	/**
	 * Opening stock counts as units received (owner, 24 Nov). The badge rule leaves a product that
	 * has only ever held one unit without "Only N left", and that rule reads units received; without
	 * this, everything loaded at launch would stay unbadged, and its first restock after selling out
	 * would not show Back in stock (a purchase entry needs units received before it). A load is a
	 * product's first stock, never a return to stock, so its back-in-stock date stays as it was.
	 * Stock is in stock units: pieces, or tenths of a metre. Counted in the load's own step, so they are never one
	 * without the other.
	 */
	private async addUnitsReceived(rows: OpeningStockRecord['rows'], context: TransactionContext): Promise<void> {
		const received = new Map<string, number>();
		for (const row of rows) received.set(row.productId, (received.get(row.productId) ?? 0) + row.quantity);
		for (const [productId, units] of received) await this.products.addReceived(productId, units, context);
	}

	/** Posted loads, newest first, with who posted them; cost and value only for `stock.cost` (P8). */
	async list(seeCost: boolean) {
		const loads = await this.loads.list();
		const names = await this.support.names(loads.map((load) => load.postedBy));
		return loads.map((load) => ({
			id: load.id,
			number: load.number,
			postedAt: load.postedAt,
			postedBy: load.postedBy,
			postedByName: load.postedBy ? (names.get(load.postedBy) ?? null) : null,
			skus: load.rows.length,
			totalUnits: load.totalUnits,
			totalValueINR: seeCost ? load.totalValueINR : null,
		}));
	}
}
