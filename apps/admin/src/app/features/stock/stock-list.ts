import { Component, computed, effect, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { catchError, firstValueFrom, of } from 'rxjs';

import { everyRow } from '@core/lists/every-row';
import {
	PILLS,
	RupeesPipe,
	downloadCsv,
	escapeHtml,
	itemCell,
	pill,
	rupees,
	shortDate,
} from '@core/purchasing/purchasing-format';
import { tablePage } from '@core/purchasing/purchasing.gateway';
import { STOCK_KEYS, StockGateway } from '@core/purchasing/stock.gateway';
import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { CategoryService } from '@data-access/services/category.service';
import { categoryPaths } from '@features/purchasing/purchase-entry/draft-product-popup';
import { quantityText } from '@features/purchasing/shared/purchasing-labels';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { PluralPipe } from '@shared/pipes/language.pipes';
import { ExportMenu, type CsvWriter, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { Table } from '@shared/ui/table/table';

import { AdjustPopup } from './adjust-popup';
import { injectStockPlaces } from './stock-places';

import type { AdminCategoryRow, StockListQuery, StockListRow } from '@saha-textile/contracts';

export type StockFilter = StockListQuery['filter'];

export interface StockTableRow {
	id: string;
	productId: string;
	item: string;
	onHand: string;
	held: string;
	inOrders: string;
	free: string;
	sold: string;
	status: string;
	value: string;
	lastReceived: string;
	row: StockListRow;
}

const muted = (text: string) => `<span class="text-muted">${text}</span>`;
const small = (text: string, tone = 'text-muted') => `<small class="d-block ${tone}">${text}</small>`;

/** A piece older than this many days is drawn in red, as the "Older than 180 days" filter counts it. */
const OLD_PIECE_DAYS = 180;

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Where the pieces are, under the item's name: being checked for an order, and each reason pieces are held for. */
export function whereLines(row: StockListRow, t: Translate): string[] {
	const qty = (units: number) => quantityText(units, row.soldBy, t);
	return [
		...(row.beingChecked ? [t('stock_being_checked', { qty: qty(row.beingChecked) })] : []),
		...row.heldBy.map((hold) =>
			t('stock_held_as', { qty: qty(hold.quantity), reason: t(`stock_held_as_${hold.reason}`) }),
		),
	];
}

/**
 * Last received with its age under it; when an older piece is still on the shelf, that piece's age as well (in red
 * past 180 days). The stock list's "Oldest piece" column is read here.
 */
export function lastReceivedCell(row: StockListRow, t: Translate): string {
	if (!row.lastReceivedOn) return '—';
	const days = row.lastReceivedDays;
	const ago =
		days === null
			? ''
			: small(
					days === 0
						? t('received_today')
						: days === 1
							? t('received_1_day_ago')
							: t('received_n_days_ago', { count: days }),
				);
	const oldest = row.oldestPieceDays;
	const older =
		oldest !== null && days !== null && oldest > days
			? small(
					t('stock_oldest_piece_days', { count: oldest }),
					oldest > OLD_PIECE_DAYS ? 'text-danger fw-semibold' : 'text-muted',
				)
			: '';
	return `${shortDate(row.lastReceivedOn)}${ago}${older}`;
}

/**
 * One variant as the stock list draws it: metres in every column for fabric, cost only for those allowed (P8). The
 * category sits beside the SKU, and where the pieces are (being checked, held and why) under it.
 */
export function toStockRow(row: StockListRow, t: Translate): StockTableRow {
	const qty = (units: number) => quantityText(units, row.soldBy, t);
	return {
		id: row.variantId,
		productId: row.productId,
		item: itemCell({
			imageUrl: row.imageUrl,
			title: row.title,
			sku: row.sku,
			optionsLabel: [row.optionsLabel, row.categoryName].filter(Boolean).join(' · '),
			note: whereLines(row, t),
		}),
		onHand: qty(row.onHand),
		held: row.held ? qty(row.held) : muted('0'),
		inOrders: row.inOrders ? qty(row.inOrders) : muted('0'),
		free: `<strong>${qty(row.freeToSell)}</strong>`,
		sold: row.soldToShip ? qty(row.soldToShip) : muted('0'),
		status: pill(PILLS.stock[row.status], t(`stock_status_${row.status}`)),
		value: row.valueAtCostINR === null ? '—' : rupees(row.valueAtCostINR),
		lastReceived: lastReceivedCell(row, t),
		row,
	};
}

/**
 * Stock › All stock (i01): on hand, held, in orders and free to sell for every item. A Location choice comes first in
 * the filter row (brief "Locations, refunds and money from abroad" §2–3, approved 2026-12-07): All locations (the
 * company's totals) or one location, starting where the header is and changed here without changing the header.
 * Every figure, tile and filter is then that location's; row actions happen there (on All, they ask where first). A
 * location the reader doesn't work at shows view only: its quantities, a note, no cost, no changes.
 */
@Component({
	selector: 'app-stock-list',
	templateUrl: './stock-list.html',
	imports: [
		FormsModule,
		HasPermissionDirective,
		PageWrapper,
		PluralPipe,
		RouterModule,
		RupeesPipe,
		Table,
		TranslocoModule,
		ExportMenu,
	],
})
export class StockList {
	private readonly router = inject(Router);
	private readonly gateway = inject(StockGateway);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	private readonly categories = inject(CategoryService);

	private readonly table = viewChild(Table);
	readonly places = injectStockPlaces();
	/**
	 * The location chosen on this page; until then, the header's (§2), or the one a link names (`?location=`: part 7,
	 * a store's name in an order card's stock panel opens its stock).
	 */
	private readonly picked = signal<string | null>(
		inject(ActivatedRoute, { optional: true })?.snapshot?.queryParamMap?.get('location') ?? null,
	);
	/** '' for All locations. */
	readonly locationId = computed(() => this.picked() ?? this.places.start());
	readonly filter = signal<StockFilter>('all');
	readonly categoryId = signal('');
	private readonly params = signal<Params>({});
	readonly query = injectQuery(() => ({
		queryKey: [...STOCK_KEYS.stock, 'list', this.locationId(), this.filter(), this.categoryId(), this.params()],
		queryFn: () =>
			firstValueFrom(
				this.gateway.list({
					...this.where(),
					filter: this.filter(),
					...(this.categoryId() ? { categoryId: this.categoryId() } : {}),
					...tablePage(this.params()),
				}),
			),
		// It starts where the header is, so it waits to know that.
		enabled: this.places.ready(),
	}));
	/** Whose figures these are (§2–3): the location, whether the reader works there, whether cost shows. */
	readonly scope = computed(() => this.query.data()?.scope ?? { locationId: null, inReach: true, seesCost: false });
	readonly canSeeCost = computed(() => this.scope().seesCost);
	/** §3: a location outside the reader's reach: quantities only, no cost, no changes. */
	readonly viewOnly = computed(() => !this.scope().inReach);
	/** §3, as drawn: "View only. You don’t work at <place>: … use **Request stock**." */
	readonly viewOnlyNote = computed(() =>
		this.transloco.translate('stock_view_only', {
			place: escapeHtml(this.places.nameOf(this.scope().locationId)),
			action: `<b>${escapeHtml(this.transloco.translate('tr_request_stock'))}</b>`,
		}),
	);
	private readonly categoryRows = toSignal(
		this.categories.getCategoryRows().pipe(catchError(() => of([] as AdminCategoryRow[]))),
		{
			initialValue: [] as AdminCategoryRow[],
		},
	);
	readonly categoryOptions = computed(() => categoryPaths(this.categoryRows(), this.transloco.getActiveLang()));
	readonly tiles = computed(() => this.query.data()?.tiles ?? null);
	readonly counts = computed(
		() => this.query.data()?.counts ?? { low: 0, out: 0, held: 0, older180: 0, soldToShip: 0 },
	);
	readonly filters: ReadonlyArray<{
		key: StockFilter;
		label: string;
		count: 'low' | 'out' | 'held' | 'soldToShip' | 'older180' | null;
	}> = [
		{ key: 'all', label: 'filter_all', count: null },
		{ key: 'low', label: 'filter_low', count: 'low' },
		{ key: 'out', label: 'filter_out', count: 'out' },
		{ key: 'held', label: 'filter_held', count: 'held' },
		// Sold on a tax invoice and not gone yet: no longer in On hand, though the pieces are still in the building.
		{ key: 'sold_to_ship', label: 'sold_to_ship', count: 'soldToShip' },
		{ key: 'older_180', label: 'filter_older_180', count: 'older180' },
	];

	readonly tableConfig = signal<ITableConfig<StockTableRow>>({ columns: [], rowActions: [], data: [], total: 0 });

	constructor() {
		effect(() => {
			const page = this.query.data();
			const cost = this.canSeeCost();
			const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
			this.tableConfig.set({
				// Columns sized to what they hold; below desktop width each row is a small card, so nothing scrolls sideways.
				compact: true,
				columns: [
					{ title: 'item', dataField: 'item', holds: 'name', html: true },
					{ title: 'on_hand', dataField: 'onHand', holds: 'count', align: 'end' },
					{ title: 'held', dataField: 'held', holds: 'count', align: 'end', html: true },
					{ title: 'in_orders', dataField: 'inOrders', holds: 'count', align: 'end', html: true },
					{ title: 'free_to_sell', dataField: 'free', holds: 'count', align: 'end', html: true },
					{ title: 'sold_to_ship', dataField: 'sold', holds: 'count', align: 'end', html: true },
					{ title: 'status', dataField: 'status', holds: 'pill', html: true },
					...(cost
						? [
								{
									title: 'value_at_cost',
									dataField: 'value',
									holds: 'money' as const,
									align: 'end' as const,
								},
							]
						: []),
					{ title: 'last_received', dataField: 'lastReceived', holds: 'date', html: true },
				],
				rowActions: [
					{
						label: 'stock_history',
						actionToPerform: 'history',
						icon: 'ri-history-line',
						permission: 'stock.index',
					},
					// §3: no changes at a location the reader doesn't work at.
					...(this.viewOnly()
						? []
						: [
								{
									label: 'adjust_stock',
									actionToPerform: 'adjust',
									icon: 'ri-equalizer-line',
									permission: ['stock.adjust', 'stock.approve', 'stock.hold'],
								},
								{
									label: 'receive_stock',
									actionToPerform: 'receive',
									icon: 'ri-inbox-archive-line',
									permission: 'purchase.create',
								},
							]),
				],
				data: page ? page.items.map((row) => toStockRow(row, t)) : [],
				total: page ? page.total : 0,
			});
		});
	}

	setFilter(filter: StockFilter): void {
		const table = this.table();
		if (table) table.tableData['page'] = 1;
		this.filter.set(filter);
		this.params.update((params) => ({ ...params, page: 1 }));
	}

	setCategory(id: string): void {
		const table = this.table();
		if (table) table.tableData['page'] = 1;
		this.categoryId.set(id);
	}

	/** §2: another location (or All, '') on this page only; the header stays where it is. */
	setLocation(id: string): void {
		const table = this.table();
		if (table) table.tableData['page'] = 1;
		this.picked.set(id);
		this.params.update((params) => ({ ...params, page: 1 }));
	}

	/** The list's location, when one is chosen. */
	private where(): { locationId?: string } {
		return this.locationId() ? { locationId: this.locationId() } : {};
	}

	onTableChange(data?: Params): void {
		this.params.set({ ...data });
	}

	open(row: StockTableRow): void {
		void this.router.navigate(['/stock', 'items', row.id]);
	}

	onAction(action: ITableClickedAction): void {
		const row = action.data as StockTableRow | undefined;
		if (!row) return;
		if (action.actionToPerform === 'history') this.open(row);
		else if (action.actionToPerform === 'adjust') void this.adjust(row);
		else if (action.actionToPerform === 'receive')
			// §2: received at the location chosen (the entry form asks on All locations).
			void this.router.navigate(['/purchase-entries', 'create'], {
				queryParams: { variant: row.id, ...(this.locationId() ? { location: this.locationId() } : {}) },
			});
	}

	/** §2: adjust or hold at the location chosen; on All locations the popup asks which of the reader's first. */
	async adjust(row: StockTableRow): Promise<void> {
		const popup = this.modals.open(AdjustPopup, {
			size: 'lg',
			windowClass: 'theme-modal modal-lg',
			ariaLabelledBy: 'adjust_popup_title',
		});
		await (popup.componentInstance as AdjustPopup).start(
			row.row,
			this.locationId() ? { locationId: this.locationId() } : { ask: this.places.mine() },
		);
		if (await popup.result.catch(() => null))
			void this.queryClient.invalidateQueries({ queryKey: STOCK_KEYS.stock });
	}

	/** The list as filtered, as a spreadsheet (cost columns only for those allowed). */
	/** EX1: for the Export menu, written by the same code as the CSV (it fetches every row first). */
	readonly exportListSource = async (): Promise<ExportSource | null> => {
		let out: ExportSource | null = null;
		await this.exportList((fileName, header, rows) => {
			const title = this.transloco.translate('all_stock');
			out = { fileName, title, header, rows, area: 'other', narrowedBy: 'filters' };
		});
		return out;
	};

	async exportList(save: CsvWriter = downloadCsv): Promise<void> {
		const t = (key: string, params?: Record<string, unknown>) => this.transloco.translate(key, params);
		const query = {
			...this.where(),
			filter: this.filter(),
			...(this.categoryId() ? { categoryId: this.categoryId() } : {}),
			pageSize: 100,
		};
		const all = await everyRow(
			async (page) => {
				const { items, total } = await firstValueFrom(this.gateway.list({ ...query, page }));
				return { rows: items, total };
			},
			(row) => row.variantId,
			{ waits: true },
		);
		const cost = this.canSeeCost();
		save(
			'stock.csv',
			[
				t('sku'),
				t('item'),
				t('category'),
				t('on_hand'),
				t('held'),
				t('in_orders'),
				t('being_checked'),
				t('free_to_sell'),
				t('sold_to_ship'),
				...(cost ? [t('value_at_cost')] : []),
				t('last_received'),
				t('oldest_piece'),
			],
			all.map((row) => [
				row.sku,
				[row.title, row.optionsLabel].filter(Boolean).join(' · '),
				row.categoryName,
				quantityText(row.onHand, row.soldBy, t),
				quantityText(row.held, row.soldBy, t),
				quantityText(row.inOrders, row.soldBy, t),
				quantityText(row.beingChecked, row.soldBy, t),
				quantityText(row.freeToSell, row.soldBy, t),
				quantityText(row.soldToShip, row.soldBy, t),
				...(cost ? [row.valueAtCostINR] : []),
				row.lastReceivedOn,
				row.oldestPieceDays === null ? null : t('days_n', { count: row.oldestPieceDays }),
			]),
		);
	}

	/** §2: a count of the location chosen, when the reader works there. */
	startCount(): void {
		const here = this.locationId() && !this.viewOnly() ? { location: this.locationId() } : {};
		void this.router.navigate(['/stock-counts'], { queryParams: { start: 1, ...here } });
	}
}
