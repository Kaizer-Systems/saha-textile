import { Controller, Get, Header, Inject, Injectable } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
	CountAgainItem,
	type EntryAgainstCount,
	type EntryCountAgain,
	type PurchaseCountMet,
	type PurchaseEntry,
	type StockCount,
} from '@saha-textile/contracts';
import {
	type CashRepository,
	type CountedLine,
	formatQuantity,
	formatRupees,
	foundLeft,
	gainOnINR,
	type InventoryCostLayerRepository,
	istDay,
	type PurchaseEntryRepository,
	type ReceiptAgainstCounts,
	receiptAgainstCounts,
	STOCK_COUNT_TURN,
	type StockCountRepository,
	type StockLayerRow,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockReadRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import { Principal } from '../auth/ownership';
import { Audience, RequirePermissions, type AuthenticatedPrincipal } from '../auth/session.guard';
import { Returns } from '../common/returns.decorator';
import {
	CASH_REPOSITORY,
	INVENTORY_COST_LAYER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { BooksPostingService } from '../ledger/books-posting';
import { YearEndStockService } from '../ledger/year-end-stock';
import { WithinReach } from '../locations/place.decorator';
import { API_TAGS } from '../openapi-tags';
import { PurchaseItemsService } from './purchase-items.service';
import { PurchaseLocations } from './purchase-locations';
import { canSeeCost, refuse } from './purchasing-support';
import { StockWriter } from './stock-writer';

/** One item of a bill as its goods come in, with the cost layers its lines make (none yet before it is posted). */
export interface ReceivedItem {
	variantId: string;
	productId: string;
	sku: string;
	soldBy: 'piece' | 'metre';
	units: number;
	layers: { layerId: string; units: number; unitCostINR: number }[];
}

/** The goods of a bill: the day they came and the place that took them in. */
export interface ReceivedGoods {
	items: readonly ReceivedItem[];
	receivedOn: string;
	locationId: string | null;
}

interface CountMet {
	count: CountedLine['count'];
	line: CountedLine['line'];
	/** The day the item was counted. */
	day: string;
	/** Where the count corrected stock: its own place, or the default stock location for a count of every location. */
	place: string | null;
	/** The cost layer the pieces found over were put on; none when the count found none. */
	layers: StockLayerRow[];
	over: number;
}

interface Judged {
	item: ReceivedItem;
	met: CountMet[];
	result: ReceiptAgainstCounts<CountMet>;
}

/** What one count gave up to a bill: as the entry keeps it, and what the books turn back. */
export interface TakenFromCount {
	row: EntryAgainstCount & { gainINR: number };
	/** What the pieces already sold cost more at the bill's cost than at the count's (below nought: less). */
	costINR: number;
	/** The count's day in the books, and whether that is the last day of a closing year still open. */
	on: string;
	yearEnd: boolean;
	place: string | null;
}

export interface SettledReceipt {
	taken: TakenFromCount[];
	again: EntryCountAgain[];
	/** The edit log's words for both, to follow what it says of the bill; empty with neither. */
	said: string;
}

/** Who posts or voids the bill, and when. */
interface Acting {
	actor: string | null;
	at: string;
	mayPostWhenClosed?: boolean;
}

/**
 * A bill entered after a stock count, for goods that came before it (developer, 25 and 26 Dec 2026; the rule is core
 * `receiptAgainstCounts`). The count may have had the goods in hand and booked them as pieces found over. The bill then
 * takes the place of those pieces, in its own posting's transaction: stock stays as counted, the pieces stand at the
 * bill's cost, and the count's gain on them is turned back on the count's own day. What the count didn't see comes into
 * stock and waits on the list to count again; nothing is written off here.
 */
@Injectable()
export class LateReceipts {
	constructor(
		@Inject(STOCK_COUNT_REPOSITORY)
		private readonly counts: Pick<StockCountRepository, 'countedFrom' | 'keepCameWith' | 'findById'>,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: Pick<StockReadRepository, 'layersOf'>,
		@Inject(STOCK_MOVEMENT)
		private readonly movement: Pick<StockMovementPort, 'move' | 'consumeLayer' | 'locationStock'>,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY)
		private readonly layers: Pick<InventoryCostLayerRepository, 'releaseFifo'>,
		@Inject(StockWriter) private readonly writer: Pick<StockWriter, 'placeOf'>,
		@Inject(BooksPostingService)
		private readonly books: Pick<BooksPostingService, 'countGainTurnedBack' | 'countGainRestored'>,
		/** Whether the closing year a count was booked to is still open. */
		@Inject(YearEndStockService) private readonly years: Pick<YearEndStockService, 'nearestYearEnd'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'toCountAgain'>,
		@Inject(PurchaseItemsService) private readonly items: Pick<PurchaseItemsService, 'byVariants'>,
		@Inject(CASH_REPOSITORY) private readonly turns: Pick<CashRepository, 'takeTurns'>,
	) {}

	/** What the posting window says: each count the goods meet, what it gives up and what it didn't see. */
	async met(goods: ReceivedGoods, counted: boolean | null, seeCost: boolean): Promise<PurchaseCountMet[]> {
		return (await this.judged(goods, counted)).flatMap(({ item, met, result }) =>
			met.flatMap((one) => {
				const { count, line, day } = one;
				const takes = result.takes.find((take) => take.count === one)?.units ?? 0;
				const unseen = result.unseen?.count === one ? result.unseen.units : 0;
				const asks = result.asks === one;
				if (!takes && !unseen && !asks) return [];
				return [
					{
						variantId: item.variantId,
						sku: item.sku,
						soldBy: item.soldBy,
						units: item.units,
						number: count.number,
						day,
						found: foundLeft(line),
						takes,
						unseen,
						gainINR: seeCost ? gainOnINR(line, takes) : null,
						asks,
					},
				];
			}),
		);
	}

	/**
	 * Inside the bill's posting, once its goods are in: takes them off the counts that had them already. Goods of a
	 * count's own day are refused until a person has said whether they were counted.
	 */
	async take(
		goods: ReceivedGoods,
		bill: { id: string; number: string },
		counted: boolean | null,
		acting: Acting,
		context: TransactionContext,
	): Promise<SettledReceipt> {
		await this.turns.takeTurns([STOCK_COUNT_TURN], null, context);
		const taken: TakenFromCount[] = [];
		const again: EntryCountAgain[] = [];
		const said: string[] = [];
		for (const { item, result } of await this.judged(goods, counted, context)) {
			if (result.asks) {
				const { count, day } = result.asks;
				throw refuse(
					'say_if_counted',
					`Stock count ${count.number} of the day these goods came found some of them over. Say whether they were counted.`,
					'counted',
					{ number: count.number, dayOn: day },
				);
			}
			const layers = item.layers.map((layer) => ({ ...layer }));
			for (const { count: met, units } of result.takes)
				for (const layer of met.layers) {
					const take = await this.takeOff(
						met,
						layer,
						{ ...item, layers },
						units,
						goods,
						bill,
						acting,
						context,
					);
					taken.push(take);
					said.push(
						` Stock count ${met.count.number} of ${met.day} had ${formatQuantity(units, item.soldBy)} (${item.sku}) already, found over: counted once, its gain of ${formatRupees(take.row.gainINR)} turned back.`,
					);
				}
			if (result.unseen) {
				const { count, day } = result.unseen.count;
				again.push({
					variantId: item.variantId,
					units: result.unseen.units,
					countId: count.id,
					countNumber: count.number,
					countDay: day,
					countedIn: null,
				});
				said.push(
					` Stock count ${count.number} of ${day} didn't see ${formatQuantity(result.unseen.units, item.soldBy)} (${item.sku}): on the list to count again.`,
				);
			}
		}
		return { taken, again, said: said.join('') };
	}

	/** Inside the same posting, once the bill itself is in the books: each count's gain turned back, in one entry. */
	async post(
		taken: readonly TakenFromCount[],
		bill: { id: string; number: string },
		acting: Acting,
		context: TransactionContext,
	): Promise<void> {
		// Every row of one count carries the same count, day and place.
		const counts = new Map(taken.map((take) => [take.row.countId, take]));
		for (const [id, { row, on, yearEnd, place }] of counts)
			await this.books.countGainTurnedBack(
				bill,
				{ id, number: row.number, on, yearEnd, locationId: place },
				taken
					.filter((take) => take.row.countId === id)
					.map(({ row: { variantId, gainINR }, costINR }) => ({ variantId, gainINR, costINR })),
				istDay(acting.at),
				context,
				acting.actor,
				!!acting.mayPostWhenClosed,
			);
	}

	/** What a posted entry took off counts that still stand: a reversed count has nothing to give back to. */
	async standing(entry: Pick<PurchaseEntry, 'againstCounts'>): Promise<EntryAgainstCount[]> {
		const rows = entry.againstCounts ?? [];
		const standing = new Set<string>();
		for (const id of new Set(rows.map((row) => row.countId))) {
			const count = await this.counts.findById(id);
			if (count && !count.reversal) standing.add(id);
		}
		return rows.filter((row) => standing.has(row.countId));
	}

	/**
	 * Inside the bill's voiding, before its pieces go out: the counts have back what they gave up, on the layers it was
	 * on, and the gains stand again.
	 */
	async giveBack(
		rows: readonly EntryAgainstCount[],
		entry: Pick<PurchaseEntry, 'id' | 'number'>,
		acting: Acting,
		context: TransactionContext,
	): Promise<void> {
		const today = istDay(acting.at);
		for (const row of rows) {
			const count = await this.counts.findById(row.countId, context);
			// Reversed since it was read (`standing`): what stands on the bill's layers is no longer what was worked out.
			if (!count || count.reversal) throw new StockMovementRefusedError(row.variantId);
			const { variantId, units, countLayerId, swapped } = row;
			await this.layers.releaseFifo(
				{ variantId, allocations: [{ layerId: countLayerId, quantity: units }], on: today },
				context,
			);
			for (const part of swapped) await this.movement.consumeLayer(countLayerId, part.units, context, today);
			if (swapped.length)
				await this.layers.releaseFifo(
					{
						variantId,
						allocations: swapped.map((part) => ({ layerId: part.layerId, quantity: part.units })),
						on: today,
					},
					context,
				);
			for (const line of count.lines.filter((of) => of.variantId === variantId)) {
				await this.move(count, line, units, {
					note: `${entry.number} voided`,
					place: await this.placeOf(count),
					on: today,
					guard: false,
					acting,
					context,
				});
				await this.counts.keepCameWith(
					count.id,
					variantId,
					(line.cameWith ?? []).filter((bill) => bill.entryId !== entry.id),
					context,
				);
			}
		}
		for (const countId of new Set(rows.map((row) => row.countId)))
			await this.books.countGainRestored({ ...entry, voidedOn: today }, countId, context, acting.actor);
	}

	/** The items to count again: goods that came before a count that didn't see them, the oldest first. */
	async toCountAgain(
		principal: AuthenticatedPrincipal | undefined,
		reach: string[] | null,
	): Promise<CountAgainItem[]> {
		const waiting = (await this.entries.toCountAgain(reach)).flatMap((entry) =>
			(entry.countAgain ?? []).filter((row) => row.countedIn === null).map((row) => ({ entry, row })),
		);
		const options = await this.items.byVariants([...new Set(waiting.map(({ row }) => row.variantId))], null);
		const itemOf = new Map(options.map((item) => [item.variantId, item]));
		return waiting.flatMap(({ entry, row }) => {
			const item = itemOf.get(row.variantId);
			if (!item) return [];
			return [
				{
					item: canSeeCost(principal) ? item : { ...item, lastCostINR: null },
					locationId: entry.locationId,
					units: row.units,
					entryId: entry.id,
					entryNumber: entry.number,
					goodsOn: entry.goodsReceivedOn,
					countNumber: row.countNumber,
					countDay: row.countDay,
				},
			];
		});
	}

	/** Where a count corrected stock. */
	private placeOf(count: Pick<StockCount, 'posting' | 'locationId'>): Promise<string | null> {
		return this.writer.placeOf(count.posting?.locationId ?? count.locationId);
	}

	/** Each item against the posted counts of its place, or of every location, from the day the goods came. */
	private async judged(
		{ items, receivedOn, locationId }: ReceivedGoods,
		counted: boolean | null,
		context?: TransactionContext,
	): Promise<Judged[]> {
		const place = await this.writer.placeOf(locationId);
		const rows = await this.counts.countedFrom(
			{ variantIds: items.map((item) => item.variantId), day: receivedOn, locationId: place },
			context,
		);
		const judged: Judged[] = [];
		for (const item of items) {
			const met: CountMet[] = [];
			for (const { count, line } of rows)
				if (line.variantId === item.variantId) met.push(await this.meet(count, line, place, context));
			judged.push({
				item,
				met,
				result: receiptAgainstCounts({ units: item.units, receivedOn, counts: met, counted }),
			});
		}
		return judged;
	}

	private async meet(
		count: CountedLine['count'],
		line: CountedLine['line'],
		received: string | null,
		context?: TransactionContext,
	): Promise<CountMet> {
		const place = await this.placeOf(count);
		const met = { count, line, day: istDay(line.countedAt ?? count.startedAt), place, layers: [], over: 0 };
		const found = foundLeft(line);
		if (!found) return met;
		const own = count.posting?.layers?.find((layer) => layer.variantId === line.variantId)?.layerId;
		const layer = (await this.stock.layersOf(line.variantId)).find((row) =>
			own
				? row.id === own
				: // Posted before a count kept its layers: the one it made carries its number.
					row.sourceType === 'manual_adjustment' &&
					row.sourceNumber === (count.posting?.adjustmentNumber ?? count.number),
		);
		if (!layer) return met;
		if (place === received) return { ...met, layers: [layer], over: found };
		// A count of every location put what it found at the default one: only what is still free there can go from it.
		const there = (await this.movement.locationStock([line.variantId], context)).find(
			(row) => row.locationId === place,
		);
		const free = there ? there.onHand - there.held - there.reserved : 0;
		return { ...met, layers: [layer], over: Math.max(0, Math.min(found, free, layer.quantityRemaining)) };
	}

	/**
	 * One item's pieces off one count. Its cost layer gives them up on the count's own day in the books. Those already
	 * gone from it (sold, sent away) went out at the count's cost; the bill's layer stands in for them from today, so
	 * what is left on the shelf stands at the bill's cost.
	 */
	private async takeOff(
		met: CountMet,
		layer: StockLayerRow,
		/** Its layers say how many of the bill's pieces no count has swapped yet. */
		item: ReceivedItem,
		units: number,
		goods: ReceivedGoods,
		bill: { id: string; number: string },
		acting: Acting,
		context: TransactionContext,
	): Promise<TakenFromCount> {
		const { count, line, day, place } = met;
		const { variantId } = item;
		const today = istDay(acting.at);
		// The count's day in the books: a closing year's last day, else the day it was posted.
		const closing = count.yearEnd?.differencesTo === 'closing_year' ? count.yearEnd : null;
		const on = closing?.yearEnd ?? istDay(count.postedAt);
		const gone = units - Math.min(units, layer.quantityRemaining);
		if (gone)
			await this.layers.releaseFifo(
				{ variantId, allocations: [{ layerId: layer.id, quantity: gone }], on: today },
				context,
			);
		await this.movement.consumeLayer(layer.id, units, context, on);
		const swapped: EntryAgainstCount['swapped'] = [];
		let costINR = 0;
		let left = gone;
		for (const own of item.layers) {
			const part = Math.min(left, own.units);
			if (part <= 0) continue;
			await this.movement.consumeLayer(own.layerId, part, context, today);
			swapped.push({ layerId: own.layerId, units: part });
			costINR += part * (own.unitCostINR - layer.unitCostINR);
			own.units -= part;
			left -= part;
		}
		await this.move(count, line, -units, {
			note: `Came with ${bill.number}`,
			place,
			on,
			guard: place !== (await this.writer.placeOf(goods.locationId)),
			acting,
			context,
		});
		const gainINR = gainOnINR(line, units);
		await this.counts.keepCameWith(
			count.id,
			variantId,
			[
				...(line.cameWith ?? []),
				{
					entryId: bill.id,
					number: bill.number,
					units,
					goodsOn: goods.receivedOn,
					enteredOn: today,
					gainINR,
				},
			],
			context,
		);
		return {
			row: {
				countId: count.id,
				number: count.number,
				day,
				variantId,
				units,
				gainINR,
				countLayerId: layer.id,
				swapped,
			},
			costINR,
			on,
			yearEnd: !!closing && (await this.yearOpen(count.startedAt, closing.year)),
			place,
		};
	}

	/** Whether the closing year a count was booked to is still open. */
	private async yearOpen(countStartedAt: string, year: string): Promise<boolean> {
		const near = await this.years.nearestYearEnd(istDay(countStartedAt));
		return near?.year === year && !near.closed;
	}

	private async move(
		count: Pick<StockCount, 'id' | 'number' | 'posting'>,
		line: Pick<StockCount['lines'][number], 'variantId' | 'productId'>,
		quantityDelta: number,
		of: {
			note: string;
			place: string | null;
			on: string;
			guard: boolean;
			acting: Acting;
			context: TransactionContext;
		},
	): Promise<void> {
		await this.movement.move(
			{
				variantId: line.variantId,
				productId: line.productId,
				quantityDelta,
				heldDelta: 0,
				source: 'stock_count',
				reasonCode: 'manual_recount_correction',
				note: of.note,
				referenceType: 'stock_count',
				referenceId: count.id,
				referenceNumber: count.posting?.adjustmentNumber ?? count.number,
				actorUserId: of.acting.actor,
				approverUserId: null,
				at: of.acting.at,
				on: of.on,
				...(of.place ? { locationId: of.place, ...(of.guard ? { guardLocation: true } : {}) } : {}),
			},
			of.context,
		);
	}
}

@ApiTags(API_TAGS.stock)
@Audience('admin')
@Controller('admin/stock-counts')
export class CountAgainController {
	constructor(
		private readonly late: LateReceipts,
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'listReach'>,
	) {}

	@WithinReach('see')
	@Get('again')
	@Header('Cache-Control', 'no-store')
	@RequirePermissions('stock_count.count')
	@Returns(CountAgainItem.array())
	@ApiOperation({
		operationId: 'listItemsToCountAgain',
		summary: 'Items to count again: goods that came before a count that did not see them, billed after it',
	})
	async again(@Principal() principal?: AuthenticatedPrincipal) {
		return this.late.toCountAgain(principal, await this.places.listReach(principal));
	}
}
