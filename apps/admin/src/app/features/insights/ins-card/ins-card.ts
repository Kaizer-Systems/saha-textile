import { HttpErrorResponse } from '@angular/common/http';
import {
	Component,
	computed,
	DestroyRef,
	DOCUMENT,
	effect,
	ElementRef,
	inject,
	input,
	linkedSignal,
	output,
	signal,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { istDay } from '@saha-textile/core-domain/purchasing';
import { injectMutation, injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateValue } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { INSIGHTS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { ChartTokensStore } from '@core/insights/chart-tokens';
import { InsightsState, isFiltered } from '@core/insights/insights-state';
import {
	INSIGHT_KEYS,
	type InsightParams,
	type InsightReadPath,
	InsightsGateway,
} from '@core/insights/insights.gateway';
import { purchaseWords } from '@core/purchasing/purchase-refusal';
import { toUnits } from '@core/purchasing/purchasing-format';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { translateCount } from '@shared/pipes/language.pipes';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { InsChart, type InsMenuOpen, type InsPick } from '@shared/ui/ins-chart/ins-chart';
import { InsMenu, type InsMenuItem } from '@shared/ui/ins-menu/ins-menu';

import { count, countryName, dayLabel, inr, inrShort, measured, nameIn, type Option, type Words } from '../charts/base';
import { RACE_BARS, RACE_STEP_MS, raceFrame, raceOf } from '../charts/race';
import { InsCountUpDirective } from '../count-up';
import { type ColumnKind, type DrawContext, type MarkTarget, WIDGET_BY_ID, type WidgetDef } from '../widgets';

import type { KindShape } from '../charts/everyday';
import type {
	InsightAccessResponse,
	InsightBreakdownResponse,
	InsightOverviewResponse,
	InsightRestockResponse,
	InsightReturnsByStateResponse,
	InsightWidget,
} from '@saha-textile/contracts';

/** The six number tiles of E1, in the brief's order; `inverse` means less is better (money returned). */
export const TILES = [
	{ key: 'sales', money: true, inverse: false, icon: 'ri-wallet-3-line', tab: 'sales' },
	{ key: 'orders', money: false, inverse: false, icon: 'ri-file-list-3-line', tab: 'sales' },
	{ key: 'aov', money: true, inverse: false, icon: 'ri-price-tag-3-line', tab: 'sales' },
	{ key: 'pieces', money: false, inverse: false, icon: 'ri-t-shirt-air-line', tab: 'products' },
	{ key: 'newCustomers', money: false, inverse: false, icon: 'ri-user-add-line', tab: 'customers' },
	{ key: 'returns', money: true, inverse: true, icon: 'ri-arrow-go-back-line', tab: 'money' },
] as const;

type Menu = InsMenuOpen & {
	kind: 'mark' | 'card' | 'boards';
	title: string;
	items: readonly InsMenuItem[];
	target: MarkTarget | null;
};

/** Sarees the full running-out list shows; the stock reorder list has them all. */
export const RESTOCK_ROWS = 15;

/** A tile's change on the compare range, and whether it is good news. */
export function tileChange(
	now: number,
	before: number | null | undefined,
	inverse: boolean,
): { text: string; good: boolean } | null {
	if (!before) return null;
	const change = (now / before - 1) * 100;
	return {
		text: `${change >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(change))}%`,
		good: inverse ? change <= 0 : change >= 0,
	};
}

/** A local calendar day from a time-axis value (the axis reads `YYYY-MM-DD` as local midnight). */
export function dayAt(value: number): string {
	const day = new Date(value + 12 * 3_600_000);
	const pad = (part: number) => String(part).padStart(2, '0');
	return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/**
 * One Insights card (brief "The screen", X1–X14): its title and switches, the picture or its table,
 * full screen, the ⋯ and right-click menus, and the plain-words lines under it. Any ready-made chart
 * draws through this card, on a tab, in the Deep dive or on a board.
 */
@Component({
	selector: 'app-ins-card',
	imports: [TranslocoModule, RouterLink, Select2, InsChart, InsMenu, ExportMenu, InsCountUpDirective],
	templateUrl: './ins-card.html',
})
export class InsCard {
	private readonly gateway = inject(InsightsGateway);
	private readonly stock = inject(StockGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly colours = inject(ChartTokensStore);
	private readonly notifier = inject(NotificationService);
	private readonly router = inject(Router);
	private readonly auth = inject(AuthStore);
	private readonly client = inject(QueryClient);
	private readonly page = inject(DOCUMENT);
	private readonly destroyRef = inject(DestroyRef);
	/** The page's filter bar; a board's own dates have none. */
	readonly state = inject(InsightsState, { optional: true });

	readonly widget = input.required<InsightWidget>();
	/** What the filter bar (or the board's dates) asks for. */
	readonly params = input<InsightParams>({});
	readonly access = input<InsightAccessResponse | null>(null);
	/** The Overview's look: no plain words, the map alone, five sarees in the list. */
	readonly compact = input(false);
	/** On a board: no plain words, and the menu offers Remove. */
	readonly board = input(false);
	/** E1: a tile opens the tab behind it. */
	readonly openTab = output<string>();
	readonly removed = output<void>();

	readonly chart = viewChild<InsChart>('picture');
	/** The note's words box, which takes the cursor as soon as a day is picked (ins-note). */
	private readonly noteBox = viewChild<ElementRef<HTMLInputElement>>('note');
	private readonly focusNote = effect(() => this.noteBox()?.nativeElement.focus());

	readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly def = computed(() => WIDGET_BY_ID.get(this.widget()) as WidgetDef);
	readonly key = computed(() => this.widget().toLowerCase());
	readonly local = signal<Record<string, string>>({});
	readonly drill = signal<DrawContext['drill']>(null);
	readonly shape = signal<KindShape>('donut');
	readonly showTable = signal(false);
	readonly full = signal(false);
	readonly menu = signal<Menu | null>(null);
	readonly size = signal<readonly [number, number]>([640, 300]);
	readonly placing = signal(false);
	readonly noteDay = signal<string | null>(null);
	readonly zoomed = signal<{ from: string; to: string } | null>(null);
	readonly replace = signal(false);
	/** E3's month-by-month race (X8): the month on screen (null when the race is not showing) and whether it plays. */
	readonly raceAt = signal<number | null>(null);
	readonly racePlaying = signal(false);
	private raceTimer: ReturnType<typeof setInterval> | null = null;
	private readonly stopTimer = this.destroyRef.onDestroy(() => this.clearRace());

	readonly words: Words = (key, params) => this.transloco.translate(key, params);

	private readonly countryAsked = computed(() => this.params()['country']);
	/** D30's country, picked on the card: other dates keep it, and the filter bar naming another country takes its place. */
	readonly countryPicked = linkedSignal<unknown, string | null>({
		source: this.countryAsked,
		computation: () => null,
	});

	/** The card's switches with their first option unless chosen. */
	readonly choices = computed<Record<string, string>>(() => {
		const out: Record<string, string> = {};
		for (const toggle of this.def().toggles ?? [])
			out[toggle.key] = this.local()[toggle.key] ?? (toggle.options[0] as string);
		const country = this.countryPicked();
		return { ...this.local(), ...out, ...(country ? { country } : {}) };
	});

	/** The card's own params: its switches, the kind it is split into and its shape (rings read the types too). */
	readonly query = computed<InsightParams>(() => {
		const own =
			this.def().params?.({ local: this.choices(), drill: this.drill(), shape: this.shape() } as DrawContext) ??
			{};
		return { ...this.params(), ...own };
	});

	readonly data = injectQuery<unknown>(() => {
		const def = this.def();
		const params = this.query();
		return {
			queryKey: INSIGHT_KEYS.read(def.path ?? 'none', params),
			queryFn: (): Promise<unknown> => firstValueFrom(this.gateway.read(def.path as InsightReadPath, params)),
			enabled: def.path !== null,
			placeholderData: keepPreviousData,
		};
	});

	readonly secondData = injectQuery<unknown>(() => {
		const second = this.def().second;
		const params = { ...this.params(), ...(second?.params?.({ local: this.choices() } as DrawContext) ?? {}) };
		return {
			queryKey: INSIGHT_KEYS.read(second?.path ?? 'none', params),
			queryFn: (): Promise<unknown> => firstValueFrom(this.gateway.read(second?.path as InsightReadPath, params)),
			enabled: !!second && !this.compact(),
			placeholderData: keepPreviousData,
		};
	});

	/** The race's answer: each month's own top ten sarees, each naming its kind (for its colour). */
	readonly raceMonths = injectQuery<InsightBreakdownResponse>(() => {
		const params: InsightParams = {
			...this.params(),
			dim: 'product',
			split: 'month',
			measure: this.choices()['unit'] === 'pieces' ? 'pieces' : 'sales',
			top: RACE_BARS,
			perSplit: true,
			withKind: true,
		};
		return {
			queryKey: INSIGHT_KEYS.read('breakdown', params),
			queryFn: () => firstValueFrom(this.gateway.read('breakdown', params)),
			enabled: this.raceAt() !== null,
		};
	});

	readonly race = computed(() => {
		const months = this.raceMonths.data();
		return months ? raceOf(months.rows) : null;
	});

	readonly context = computed<DrawContext>(() => {
		this.lang();
		const compare = this.query()['compare'];
		return {
			t: this.colours.tokens(),
			w: this.words,
			lang: this.lang(),
			narrow: this.size()[0] < 420,
			size: this.size(),
			compareName: this.words(compare === 'previous' ? 'ins_compare_previous' : 'ins_compare_last_year'),
			local: this.choices(),
			drill: this.drill(),
			shape: this.shape(),
			settings: this.access()?.settings ?? null,
		};
	});

	/** A word key when the answer cannot be drawn yet. */
	readonly blank = computed<string | null>(() => {
		const data = this.data.data();
		const def = this.def();
		if (!data) return null;
		return (
			def.blank?.(this.context(), data as never) ?? (def.empty?.(data as never) ? 'ins_nothing_to_show' : null)
		);
	});

	readonly subtitle = computed<string | null>(() => {
		const data = this.data.data();
		const subtitle = this.def().subtitle;
		return data && subtitle ? subtitle(this.context(), data as never) : null;
	});

	/** What this card leaves out while the page is filtered. */
	readonly filterNote = computed<string | null>(() =>
		isFiltered(this.params()) ? (this.def().filtered ?? null) : null,
	);

	readonly option = computed<Option | null>(() => {
		const def = this.def();
		const data = this.data.data();
		const race = this.race();
		const frame = this.raceAt();
		if (race && frame !== null) {
			const window = this.page.defaultView as Window;
			return raceFrame(
				this.colours.tokens(),
				this.words,
				race,
				frame,
				this.choices()['unit'] === 'pieces',
				this.lang(),
				this.size()[0] < 420,
				window.matchMedia('(prefers-reduced-motion: reduce)').matches,
			);
		}
		if (!def.option || this.blank() || (def.path && !data)) return null;
		return def.option(this.context(), data as never);
	});

	readonly secondOption = computed<Option | null>(() => {
		const second = this.def().second;
		const data = this.secondData.data();
		return second && data && !this.compact() ? second.option(this.context(), data as never) : null;
	});

	readonly table = computed(() => {
		const data = this.data.data();
		return this.def().path && !data ? null : this.def().table(this.context(), data as never);
	});

	readonly problem = computed<string | null>(() => {
		const error = this.data.error();
		if (!error) return null;
		return error instanceof HttpErrorResponse && error.status === 403 ? 'ins_not_allowed' : 'ins_load_failed';
	});

	/** E1's tiles. */
	readonly tiles = computed(() => {
		const data = this.data.data() as InsightOverviewResponse | undefined;
		if (this.def().kind !== 'tiles' || !data) return [];
		return TILES.map((tile) => ({
			...tile,
			value: data.totals[tile.key],
			change: tileChange(data.totals[tile.key], data.compareTotals?.[tile.key], tile.inverse),
			spark: data.spark.map((point) => point[tile.key]),
		}));
	});

	/** E6's sarees running out, five on the Overview. */
	readonly restockMore = computed(
		() =>
			((this.data.data() as InsightRestockResponse | undefined)?.rows.length ?? 0) > RESTOCK_ROWS &&
			!this.compact(),
	);

	readonly restock = computed(() => {
		const data = this.data.data() as InsightRestockResponse | undefined;
		if (this.def().kind !== 'list' || !data) return [];
		return data.rows.slice(0, this.compact() ? 5 : RESTOCK_ROWS);
	});

	readonly canOrder = computed(() =>
		['stock_report.index', 'purchase_order.create'].every((code) => this.auth.permissions().includes(code)),
	);
	readonly canNote = computed(() => this.widget() === 'E2' && !!this.access()?.create);
	readonly notes = computed(() =>
		this.widget() === 'E2'
			? ((
					this.data.data() as
						{ notes?: Array<{ id: string; day: string; text: string; mine: boolean }> } | undefined
				)?.notes ?? [])
			: [],
	);

	/** D6 "Did the sale pay off?": the sale events to pick from, and the one on show. */
	readonly eventOptions = computed<Select2Data>(() => {
		const data = this.data.data() as { events?: Array<{ id: string; name: unknown }> } | undefined;
		return this.widget() === 'D6'
			? (data?.events ?? []).map((event) => ({ value: event.id, label: this.name(event.name) }))
			: [];
	});
	readonly eventChosen = computed(
		() => (this.data.data() as { selected?: { id: string } | null } | undefined)?.selected?.id ?? null,
	);

	pickEvent(value: Select2UpdateValue): void {
		if (typeof value === 'string' && value !== this.eventChosen()) this.setLocal('event', value);
	}

	/**
	 * D30 "Returns and undelivered parcels by State": the company's own country first, then every other one with orders
	 * in these dates, and the one on show (brief "Dropdowns, alerts and screen polish", ins-d30).
	 */
	readonly countryOptions = computed<Select2Data>(() => {
		const data = this.data.data() as InsightReturnsByStateResponse | undefined;
		if (this.widget() !== 'D30' || !data) return [];
		const lang = this.lang();
		return data.countries.map(({ country, orders }) => ({
			value: country,
			label: countryName(country, lang),
			data: {
				note:
					country === data.homeCountry
						? this.words('ins_d30_own_country')
						: translateCount(this.transloco, 'cno_orders', orders),
			},
		}));
	});
	readonly countryChosen = computed(
		() => this.countryPicked() ?? (this.data.data() as InsightReturnsByStateResponse | undefined)?.country ?? null,
	);

	pickCountry(value: Select2UpdateValue): void {
		if (typeof value === 'string' && value !== this.countryChosen()) this.countryPicked.set(value);
	}

	readonly money = (value: number) => inr(value);
	readonly short = (value: number) => inrShort(value);
	readonly whole = (value: number) => count(value);
	readonly measured = (value: number, soldBy: 'piece' | 'metre') => measured(this.words, value, soldBy);
	readonly day = (value: string) => dayLabel(value, this.words);
	readonly name = (label: unknown) => nameIn(label, this.lang());

	sparkOption(values: readonly number[], inverse: boolean): Option {
		const t = this.colours.tokens();
		return {
			animation: true,
			grid: { left: 0, right: 0, top: 2, bottom: 2 },
			tooltip: { show: false },
			xAxis: { type: 'category', show: false, boundaryGap: false },
			yAxis: { type: 'value', show: false, min: 'dataMin' },
			series: [
				{
					id: 'spark',
					type: 'line',
					data: values,
					showSymbol: false,
					smooth: 0.3,
					silent: true,
					lineStyle: { width: 1.5, color: inverse ? t.s[7] : t.s[0] },
				},
			],
		};
	}

	cell(value: string | number | null, kind: ColumnKind): string {
		if (value === null) return '—';
		if (typeof value === 'string') return value;
		if (kind === 'money') return inr(value);
		if (kind === 'percent') return `${Math.round(value * 10) / 10}%`;
		return count(value);
	}

	setLocal(key: string, value: string): void {
		this.local.update((now) => ({ ...now, [key]: value }));
	}

	/** The plain-words line for the view on show: Best sellers' Share % has its own words. */
	plain(part: 'tells' | 'do'): string {
		const share = this.widget() === 'E3' && this.choices()['unit'] === 'share';
		return `ins_${this.key()}_${part}${share ? '_share' : ''}`;
	}

	/** ▶ Play: one frame per month, the bars re-ranking each time; it stops on the last month. */
	playRace(): void {
		const race = this.race();
		const last = (race?.months.length ?? 1) - 1;
		if (this.raceAt() === null || (race && this.raceAt() === last)) {
			this.raceAt.set(0);
			this.replace.set(true);
		}
		this.racePlaying.set(true);
		this.clearRace();
		this.raceTimer = setInterval(() => this.stepRace(), RACE_STEP_MS);
	}

	pauseRace(): void {
		this.racePlaying.set(false);
		this.clearRace();
	}

	/** Back to the ordinary chart. */
	stopRace(): void {
		this.pauseRace();
		this.raceAt.set(null);
		this.replace.set(true);
	}

	private stepRace(): void {
		const race = this.race();
		if (!race) return;
		this.replace.set(false);
		const next = (this.raceAt() as number) + 1;
		if (next >= race.months.length - 1) this.pauseRace();
		this.raceAt.set(Math.min(next, race.months.length - 1));
	}

	private clearRace(): void {
		if (this.raceTimer) clearInterval(this.raceTimer);
		this.raceTimer = null;
	}

	setShape(shape: KindShape): void {
		this.replace.set(true);
		this.shape.set(shape);
		this.showTable.set(false);
	}

	/** A click on a mark: E5 splits a kind into its types (X3); elsewhere the whole page filters to it. */
	picked(pick: InsPick): void {
		const target = this.targetOf(pick);
		if (!target) return;
		if (this.widget() === 'E5' && !this.drill() && target.key === 'kind') {
			this.replace.set(false);
			this.drill.set({ key: target.value, name: target.name, colour: this.colourOf(pick) });
			return;
		}
		this.state?.filter(target.key, target.value, target.name);
	}

	private colourOf(pick: InsPick): string | null {
		return (pick.data as { itemStyle?: { color?: string } } | null)?.itemStyle?.color ?? null;
	}

	private targetOf(pick: InsPick): MarkTarget | null {
		const def = this.def();
		const data = this.data.data();
		return def.target && data ? def.target(this.context(), data as never, pick) : null;
	}

	/** The right-click menu on a mark (X2). */
	openMarkMenu(open: InsMenuOpen): void {
		const target = this.targetOf(open);
		const access = this.access();
		const items: InsMenuItem[] = [];
		if (target?.key === 'product')
			items.push({ key: 'open_product', icon: 'ri-shirt-line', label: 'ins_menu_open_product' });
		// Orders of a product or a State on the page's dates, or of a kind in one month (E15).
		const orders =
			target?.key === 'product' || target?.key === 'state' || (target?.key === 'kind' && !!target.range);
		if (orders && this.auth.permissions().includes('order.index'))
			items.push({ key: 'show_orders', icon: 'ri-shopping-bag-3-line', label: 'ins_menu_show_orders' });
		if (target && this.state) {
			items.push({ key: 'filter', icon: 'ri-filter-3-line', label: 'ins_menu_filter' });
			items.push({ key: 'leave_out', icon: 'ri-indeterminate-circle-line', label: 'ins_menu_leave_out' });
		}
		if (target?.key === 'kind' && this.widget() === 'E5' && !this.drill())
			items.push({ key: 'split', icon: 'ri-git-branch-line', label: 'ins_menu_split' });
		if (target) items.push({ key: 'compare', icon: 'ri-arrow-left-right-line', label: 'ins_menu_compare' });
		for (const shape of this.def().shapes ?? [])
			items.push({
				key: `shape_${shape}`,
				icon: 'ri-pie-chart-line',
				label: `ins_shape_${shape}`,
				disabled: shape === this.shape(),
			});
		items.push({ key: 'table', icon: 'ri-table-line', label: 'ins_menu_table' });
		items.push('divider');
		if (access?.create && !this.board())
			items.push({ key: 'board', icon: 'ri-add-line', label: 'ins_menu_add_board' });
		items.push({ key: 'copy', icon: 'ri-file-copy-line', label: 'ins_menu_copy', keys: 'Ctrl C' });
		items.push({ key: 'picture', icon: 'ri-image-line', label: 'ins_menu_picture' });
		items.push({ key: 'explain', icon: 'ri-question-line', label: 'ins_menu_explain' });
		this.menu.set({ ...open, kind: 'mark', title: this.markTitle(open, target), items, target });
	}

	/** The ⋯ menu of the card. */
	openCardMenu(event: MouseEvent): void {
		const access = this.access();
		const items: InsMenuItem[] = [];
		if (access?.create && !this.board())
			items.push({ key: 'board', icon: 'ri-add-line', label: 'ins_menu_add_board' });
		if (this.board()) items.push({ key: 'remove', icon: 'ri-delete-bin-line', label: 'ins_menu_remove' });
		for (const shape of this.def().shapes ?? [])
			items.push({
				key: `shape_${shape}`,
				icon: 'ri-pie-chart-line',
				label: `ins_shape_${shape}`,
				disabled: shape === this.shape(),
			});
		items.push({ key: 'picture', icon: 'ri-image-line', label: 'ins_menu_picture' });
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		this.menu.set({
			name: '',
			value: null,
			dataIndex: -1,
			seriesIndex: 0,
			data: null,
			x: box.right - 230,
			y: box.bottom + 4,
			kind: 'card',
			title: '',
			items,
			target: null,
		});
	}

	private markTitle(open: InsMenuOpen, target: MarkTarget | null): string {
		const value = Array.isArray(open.value) ? open.value[open.value.length - 1] : open.value;
		const name = target?.name ?? open.name;
		return typeof value === 'number' && value > 1000 ? `${name} · ${inrShort(value)}` : name;
	}

	view(): { width: number; height: number } {
		const window = this.page.defaultView as Window;
		return { width: window.innerWidth, height: window.innerHeight };
	}

	async chose(key: string): Promise<void> {
		const menu = this.menu() as Menu;
		this.menu.set(null);
		if (menu.kind === 'boards') {
			await this.addToBoard(key);
			return;
		}
		const target = menu.target as MarkTarget;
		if (key.startsWith('shape_')) {
			this.setShape(key.slice(6) as KindShape);
			return;
		}
		switch (key) {
			case 'open_product':
				void this.router.navigate(['/product', 'edit', target.value]);
				return;
			case 'show_orders':
				this.showOrders(target);
				return;
			case 'filter':
				this.state?.filter(target.key, target.value, target.name);
				return;
			case 'leave_out':
				this.state?.leaveOut(target.key, target.value, target.name);
				return;
			case 'split':
				this.drill.set({ key: target.value, name: target.name, colour: this.colourOf(menu) });
				return;
			case 'compare':
				void this.router.navigate(['/insights', 'builder'], {
					queryParams: { dim: 'month', split: target.key, measure: 'sales', type: 'line' },
				});
				return;
			case 'table':
				this.showTable.set(true);
				return;
			case 'board':
				await this.openBoards(menu);
				return;
			case 'remove':
				this.removed.emit();
				return;
			case 'copy':
				await this.copy(menu);
				return;
			case 'picture':
				this.download();
				return;
			default:
				this.explain(menu);
		}
	}

	/**
	 * The orders list, opened on the mark's dates (its month, else the page's) and the one product, State or kind the
	 * mark stands for.
	 */
	private showOrders(target: MarkTarget): void {
		const range = target.range ?? (this.data.data() as { range?: { from: string; to: string } } | undefined)?.range;
		const scope =
			target.key === 'product'
				? { productId: target.value }
				: target.key === 'kind'
					? { kindId: target.value }
					: { state: target.value };
		void this.router.navigate(['/order'], {
			queryParams: { ...(range ? { from: range.from, to: range.to } : {}), ...scope, label: target.name },
		});
	}

	private markNumber(menu: InsMenuOpen): number | null {
		const value = Array.isArray(menu.value) ? menu.value[menu.value.length - 1] : menu.value;
		return typeof value === 'number' ? value : null;
	}

	private async copy(menu: InsMenuOpen): Promise<void> {
		const value = this.markNumber(menu);
		const text = value === null ? menu.name : inr(value);
		try {
			await navigator.clipboard.writeText(text);
			this.notifier.showSuccess(this.words('ins_copied', { text }));
		} catch {
			this.notifier.showSuccess(text);
		}
	}

	private explain(menu: Menu): void {
		const value = this.markNumber(menu);
		const total = (this.data.data() as { total?: number } | undefined)?.total;
		const name = menu.target?.name ?? menu.name;
		this.notifier.showSuccess(
			value !== null && total
				? this.words('ins_explain_share', {
						name,
						value: inrShort(value),
						share: Math.round((value / total) * 100),
					})
				: this.words('ins_explain_value', { name, value: value === null ? '—' : inrShort(value) }),
		);
	}

	/** PNG of the picture, on the card's own background. */
	download(): void {
		const url = this.chart()?.picture(this.colours.tokens().surface);
		if (!url) return;
		const link = this.page.createElement('a');
		link.href = url;
		link.download = `${this.key()}-${istDay(new Date())}.png`;
		link.click();
	}

	/** Boards this person can add to, as a second menu. */
	private async openBoards(menu: Menu): Promise<void> {
		try {
			const boards = await this.client.fetchQuery({
				queryKey: INSIGHT_KEYS.boards,
				queryFn: () => firstValueFrom(this.gateway.boards()),
			});
			const items: InsMenuItem[] = boards.items
				.filter((board) => board.mine)
				.map((board) => ({ key: board.id, icon: 'ri-layout-grid-line', label: 'ins_board', text: board.name }));
			items.push('divider', { key: 'new', icon: 'ri-add-line', label: 'ins_new_board' });
			this.menu.set({ ...menu, kind: 'boards', title: this.words('ins_menu_add_board'), items, target: null });
		} catch {
			this.notifier.showError(this.words('ins_load_failed'));
		}
	}

	private async addToBoard(key: string): Promise<void> {
		const boards =
			(
				this.client.getQueryData(INSIGHT_KEYS.boards) as
					| {
							items: Array<{
								id: string;
								name: string;
								cards: unknown[];
								dates: string;
								openTo: 'me' | 'roles' | 'all';
								roleIds: string[];
								home: boolean;
								revision: number;
							}>;
					  }
					| undefined
			)?.items ?? [];
		const board = boards.find((item) => item.id === key);
		const card = {
			id: `card-${Date.now().toString(36)}`,
			widget: this.widget(),
			chartId: null,
			size: 'm' as const,
		};
		try {
			const saved = await firstValueFrom(
				board
					? this.gateway.saveBoard(board.id, {
							name: board.name,
							cards: [...(board.cards as never[]), card],
							dates: board.dates as never,
							openTo: board.openTo,
							roleIds: board.roleIds,
							home: board.home,
							revision: board.revision,
						})
					: this.gateway.saveBoard(null, {
							name: this.words('ins_new_board_name'),
							cards: [card],
							dates: 'page',
							openTo: 'me',
							roleIds: [],
							home: false,
						}),
			);
			void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.boards });
			this.notifier.showSuccess(this.words('ins_added_to_board', { name: saved.name }));
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
		}
	}

	/** X6: zooming the sales line offers its dates for the whole page. */
	zoomTo(range: { start: number; end: number }): void {
		this.zoomed.set(range.end > range.start ? { from: dayAt(range.start), to: dayAt(range.end) } : null);
	}

	useZoom(): void {
		const range = this.zoomed() as { from: string; to: string };
		this.state?.setDates({ preset: 'custom', from: range.from, to: range.to });
		this.zoomed.set(null);
	}

	/** X10: "Add a note", then a click on the day. */
	placeAt(value: number): void {
		this.placing.set(false);
		this.noteDay.set(dayAt(value));
	}

	readonly addNote = injectMutation(() => ({
		mutationFn: (input: { day: string; text: string }) => firstValueFrom(this.gateway.addNote(input)),
		onSuccess: () => {
			this.noteDay.set(null);
			void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.all });
		},
		onError: (error) =>
			this.notifier.showError(
				dateRefusal(error, this.words) ?? pageProblem(error, this.transloco, INSIGHTS_PAGES),
			),
	}));

	readonly deleteNote = injectMutation(() => ({
		mutationFn: (id: string) => firstValueFrom(this.gateway.deleteNote(id)),
		onSuccess: () => void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.all }),
		onError: (error) => this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES)),
	}));

	saveNote(text: string): void {
		const trimmed = text.trim();
		if (!trimmed) return;
		this.addNote.mutate({ day: this.noteDay() as string, text: trimmed.slice(0, 140) });
	}

	/** E6's Order: a draft purchase order with the supplier and the suggested quantity, opened to finish. */
	async order(row: InsightRestockResponse['rows'][number]): Promise<void> {
		try {
			const drafts = await firstValueFrom(
				this.stock.reorderToOrders([
					{
						variantId: row.variantId,
						// An order counts fabric as stock does, in tenths of a metre.
						quantity: toUnits(Math.max(1, row.suggestQty), row.soldBy),
						...(row.supplier ? { supplierId: row.supplier.id } : {}),
					},
				]),
			);
			const draft = drafts[0];
			if (draft) void this.router.navigate(['/purchase-orders', draft.id, 'edit']);
		} catch (error) {
			this.notifier.showError(purchaseWords(error, this.transloco) ?? this.words('ins_order_failed'));
		}
	}

	exportSource = (): ExportSource | null => {
		const table = this.table();
		if (!table) return null;
		return {
			fileName: `${this.key()}-${istDay(new Date())}`,
			title: this.words(`ins_${this.key()}_title`),
			header: table.columns.map((column) => column.label),
			rows: table.rows,
			kinds: Object.fromEntries(
				table.columns.map((column, index) => [
					index,
					column.kind === 'money' ? 'money' : column.kind === 'text' ? 'text' : 'number',
				]),
			),
			area: 'other',
		};
	};

	toggleFull(): void {
		this.full.update((on) => !on);
	}
}
