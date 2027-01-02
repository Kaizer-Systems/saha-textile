import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
	CompanyProfile,
	type StockCount,
	type YearCloseMark,
	type YearEndCountLines,
	type YearEndStock,
} from '@saha-textile/contracts';
import {
	addDays,
	cycleCoverage,
	daysBetween,
	lastMomentOf,
	entryTestedOn,
	financialYearOfDay,
	fullCountBasis,
	istDay,
	physicalAtYearEnd,
	yearEndStockRows,
	type CompanyRepository,
	type InventorySettingsRepository,
	type StockCountRepository,
	type StockEventsPort,
	type StockMovementPort,
	type StockReadRepository,
	type YearCloseRecord,
	type YearCloseRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import {
	COMPANY_REPOSITORY,
	INVENTORY_SETTINGS_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
	STOCK_EVENTS,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
	YEAR_CLOSE_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from './accounts-refusal';

/** The financial year's first month when the company has saved none: the contract's own default (data). */
const YEAR_START_DEFAULT = CompanyProfile.shape.financialYearStartMonth.parse(undefined);

/** How many counts one page of the list gives; year close reads every page (A-27 review: never only the first). */
const PAGE = 100;

/** A count as the year end reads it, its day in India. */
type CountRow = StockCount & { countedOn: string };

/** A year's span as year close reads it (from the company's financial-year setting). */
export interface YearSpan {
	from: string;
	to: string;
}

/** The distance and the cycle-count practice a year's stock is settled by (A-27). */
export interface YearEndStockRules {
	rollDays: number | null;
	rollDaysFrom: YearEndStock['rollDaysFrom'];
	cycleCounts: boolean;
}

/**
 * The stock a year closes on (audit 2 A-27, FY 2025-26 V-17, owner-approved 12 Dec 2026): how each warehouse is
 * settled, the rules read (the company's own setting, else RS-STOCK's dated default in force on the year's last day:
 * the day the law tests), and a count's lines worked to the year's last day by the day each movement happened.
 */
@Injectable()
export class YearEndStockService {
	constructor(
		@Inject(STOCK_COUNT_REPOSITORY) private readonly counts: Pick<StockCountRepository, 'list' | 'findById'>,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: Pick<StockReadRepository, 'variantIdsInScope' | 'items'>,
		@Inject(STOCK_MOVEMENT) private readonly movement: Pick<StockMovementPort, 'locationStock'>,
		@Inject(STOCK_EVENTS) private readonly events: StockEventsPort,
		@Inject(INVENTORY_SETTINGS_REPOSITORY) private readonly inventory: Pick<InventorySettingsRepository, 'get'>,
		@Inject(AccountsTemplatesService)
		private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		@Inject(YEAR_CLOSE_REPOSITORY) private readonly years: Pick<YearCloseRepository, 'get'>,
	) {}

	/**
	 * A-27, V-17: the year end nearest a count's day (its own year's, or the one before), inside the books: how many
	 * days away, whether within the distance, and whether that year is closed. Null when that year ended before the
	 * books start.
	 */
	async nearestYearEnd(day: string): Promise<{
		year: string;
		yearEnd: string;
		/** The year after it, by name. */
		newYear: string;
		days: number;
		within: boolean;
		closed: boolean;
	} | null> {
		const profile = await this.company.getProfile();
		const start = profile?.financialYearStartMonth ?? YEAR_START_DEFAULT;
		const own = financialYearOfDay(day, start);
		const before = financialYearOfDay(addDays(own.from, -1), start);
		const year = Math.abs(daysBetween(own.to, day)) < Math.abs(daysBetween(before.to, day)) ? own : before;
		if (profile?.booksStartOn && year.to < profile.booksStartOn) return null;
		const { rollDays } = await this.rules(year.to);
		const days = daysBetween(year.to, day);
		return {
			year: year.label,
			yearEnd: year.to,
			newYear: financialYearOfDay(addDays(year.to, 1), start).label,
			days,
			within: days === 0 || (rollDays !== null && Math.abs(days) <= rollDays),
			closed: !!(await this.years.get(year.label))?.closedAt,
		};
	}

	/** The company's distance (Settings › Inventory) when it set one, else RS-STOCK `count_roll_days` on the year end. */
	async rules(yearEnd: string): Promise<YearEndStockRules> {
		const setting = (await this.inventory.get()).yearEndCount;
		const cycleCounts = setting?.cycleCounts ?? false;
		if (setting?.rollDays !== undefined)
			return { rollDays: setting.rollDays, rollDaysFrom: 'company', cycleCounts };
		// Tested on the year's last day, as the law (and RS-STOCK's entry) says.
		const entry = entryTestedOn(await this.templates.ruleSetEntries('RS-STOCK', yearEnd), 'count_roll_days', {
			date: 'year_end',
			day: yearEnd,
		});
		const days = entry?.days ?? null;
		return { rollDays: days, rollDaysFrom: days === null ? 'none' : 'rule_data', cycleCounts };
	}

	/** Every count, page after page, each with its day in India. */
	async allCounts(): Promise<CountRow[]> {
		const out: CountRow[] = [];
		for (let page = 1; ; page += 1) {
			const { items, total } = await this.counts.list({ filter: 'all', page, pageSize: PAGE });
			out.push(...items.map((c) => ({ ...c, countedOn: istDay(c.startedAt) })));
			if (!items.length || out.length >= total) return out;
		}
	}

	/** What each warehouse held in the books at the year's end, by the day movements happened (cycle counts). */
	private async heldAtYearEnd(yearEnd: string, locationId: string): Promise<Map<string, number>> {
		const variantIds = await this.stock.variantIdsInScope({ kind: 'all', categoryIds: [] });
		const [now, after] = await Promise.all([
			this.movement.locationStock(variantIds),
			this.events.movedBetween({
				variantIds,
				after: lastMomentOf(yearEnd),
				until: null,
				locationId,
				excludeReferenceId: null,
			}),
		]);
		const held = new Map<string, number>();
		for (const row of now.filter((r) => r.locationId === locationId)) held.set(row.variantId, row.onHand);
		for (const [variantId, moved] of after) held.set(variantId, (held.get(variantId) ?? 0) - moved);
		return held;
	}

	/**
	 * A-27: each active warehouse's year-end stock, the counts still open around it, and the warehouses not settled.
	 * `record` holds the counts accepted with a reason beyond the distance and the owner's not-counted notes.
	 */
	async evaluate(
		span: YearSpan,
		warehouses: readonly { id: string; name: string }[],
		record: Pick<YearCloseRecord, 'stockNotCounted' | 'stockCountsAccepted'>,
	): Promise<{ stock: YearEndStock; posted: number; open: number; unsettled: number }> {
		const rules = await this.rules(span.to);
		const all = await this.allCounts();
		const nextEnd = `${Number(span.to.slice(0, 4)) + 1}${span.to.slice(4)}`;
		const accepted = record.stockCountsAccepted ?? {};
		const fullCounts: Parameters<typeof yearEndStockRows>[0]['fullCounts'][number][] = [];
		const farCounts: YearEndStock['farCounts'] = [];
		for (const count of all.filter((c) => c.countedOn >= span.from && c.countedOn <= nextEnd)) {
			const how = fullCountBasis(count, span.to);
			if (!how) continue;
			const days = daysBetween(span.to, count.countedOn);
			// The distance is no hard limit (second-pass review): beyond it a full count counts with a reason.
			const near = how === 'counted_on_year_end' || (rules.rollDays !== null && Math.abs(days) <= rules.rollDays);
			if (!near)
				farCounts.push({
					countId: count.id,
					number: count.number,
					locationId: count.locationId,
					countedOn: count.countedOn,
					daysFromYearEnd: days,
					accepted: accepted[count.id] ?? null,
				});
			if (near || accepted[count.id])
				fullCounts.push({ id: count.id, locationId: count.locationId, countedOn: count.countedOn, how });
		}
		const cycleCovered = new Set<string>();
		const notCountedItems = new Map<string, number>();
		if (rules.cycleCounts) {
			const inYear = all.filter(
				(c) => c.status === 'posted' && !c.reversal && c.countedOn >= span.from && c.countedOn <= span.to,
			);
			const lines = await Promise.all(inYear.map((c) => this.counts.findById(c.id)));
			for (const warehouse of warehouses) {
				const counted = new Set(
					lines
						.filter((c): c is StockCount => !!c && (c.locationId === warehouse.id || c.locationId === null))
						.flatMap((c) => c.lines.filter((l) => l.counted !== null).map((l) => l.variantId)),
				);
				const { covered, missing } = cycleCoverage(await this.heldAtYearEnd(span.to, warehouse.id), counted);
				notCountedItems.set(warehouse.id, missing);
				if (covered) cycleCovered.add(warehouse.id);
			}
		}
		const notes = record.stockNotCounted ?? {};
		const rows = yearEndStockRows({
			warehouses: warehouses.map((w) => w.id),
			yearEnd: span.to,
			fullCounts,
			cycleCovered,
			notCounted: new Set(Object.keys(notes)),
		});
		const byId = new Map(all.map((c) => [c.id, c]));
		const names = new Map(warehouses.map((w) => [w.id, w.name]));
		const locations = rows.map((row) => {
			const count = row.countId ? byId.get(row.countId) : undefined;
			const mark: YearCloseMark | null =
				row.how === 'not_counted'
					? ((notes[row.locationId] ?? notes['*']) as YearCloseMark)
					: row.countId
						? (accepted[row.countId] ?? null)
						: null;
			return {
				locationId: row.locationId,
				name: names.get(row.locationId) as string,
				how: row.how,
				countId: row.countId,
				countNumber: count?.number ?? null,
				countedOn: row.countedOn,
				daysFromYearEnd: row.countedOn ? daysBetween(span.to, row.countedOn) : null,
				mark,
				notCountedItems: rules.cycleCounts ? (notCountedItems.get(row.locationId) as number) : null,
			};
		});
		const around = all.filter((c) => c.countedOn >= span.from && c.countedOn <= nextEnd);
		return {
			stock: { yearEnd: span.to, ...rules, locations, farCounts },
			posted: fullCounts.length,
			open: around.filter((c) => ['counting', 'review', 'awaiting_approval'].includes(c.status)).length,
			unsettled: locations.filter((l) => l.how === null).length,
		};
	}

	/**
	 * A-27 (SA 501): a count's lines worked to the year's last day. The physical quantity there is what was counted
	 * less what happened between the year end and the count (worked back), or plus what happened from the count to the
	 * year end (worked forward); the books' quantity there is what is on hand now less everything that happened after
	 * the year end. Movements count by the day they happened, the count's own corrections left out.
	 */
	async workedBack(span: YearSpan, countId: string): Promise<YearEndCountLines> {
		const count = await this.counts.findById(countId);
		if (!count) throw new NotFoundException(accountsRefusal('stock_count_not_found'));
		const countedOn = istDay(count.startedAt);
		const yearEndAt = lastMomentOf(span.to);
		const direction = countedOn > span.to ? 'back' : countedOn < span.to ? 'forward' : 'none';
		const variantIds = count.lines.map((l) => l.variantId);
		const countedAt = new Map(count.lines.map((l) => [l.variantId, l.countedAt ?? count.startedAt]));
		const [between, after, now] = await Promise.all([
			direction === 'forward'
				? this.events.movedBetween({
						variantIds,
						after: count.startedAt,
						until: yearEndAt,
						locationId: count.locationId,
						excludeReferenceId: count.id,
					})
				: this.events.movedBetween({
						variantIds,
						after: yearEndAt,
						until: countedAt,
						locationId: count.locationId,
						excludeReferenceId: count.id,
					}),
			this.events.movedBetween({
				variantIds,
				after: yearEndAt,
				until: null,
				locationId: count.locationId,
				excludeReferenceId: null,
			}),
			count.locationId ? this.movement.locationStock(variantIds) : this.stock.items(variantIds),
		]);
		const onHand = (variantId: string): number =>
			Array.isArray(now)
				? (now.find((r) => r.variantId === variantId && r.locationId === count.locationId)?.onHand ?? 0)
				: (now.get(variantId)?.onHand ?? 0);
		const lines = count.lines.map((line) => {
			const moved = direction === 'none' ? 0 : (between.get(line.variantId) ?? 0);
			const booksAtYearEnd = onHand(line.variantId) - (after.get(line.variantId) ?? 0);
			const physical = line.counted === null ? null : physicalAtYearEnd(line.counted, moved, direction);
			return {
				variantId: line.variantId,
				sku: line.sku,
				title: line.title,
				soldBy: line.soldBy,
				counted: line.counted,
				movedBetween: moved,
				booksAtYearEnd,
				physicalAtYearEnd: physical,
				differenceAtYearEnd: physical === null ? null : physical - booksAtYearEnd,
			};
		});
		return {
			countId: count.id,
			number: count.number,
			locationId: count.locationId,
			countedOn,
			yearEnd: span.to,
			direction,
			lines,
		};
	}
}
