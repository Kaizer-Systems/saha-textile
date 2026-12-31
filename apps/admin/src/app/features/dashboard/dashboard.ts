import { isPlatformBrowser, SlicePipe, AsyncPipe } from '@angular/common';
import {
	Component,
	computed,
	effect,
	ElementRef,
	inject,
	PLATFORM_ID,
	Renderer2,
	signal,
	DOCUMENT,
	viewChild,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbRating, NgbRatingConfig } from '@ng-bootstrap/ng-bootstrap';
import {
	ApexAxisChartSeries,
	ApexChart,
	ApexDataLabels,
	ApexFill,
	ApexGrid,
	ApexLegend,
	ApexMarkers,
	ApexResponsive,
	ApexStroke,
	ApexTitleSubtitle,
	ApexTooltip,
	ApexXAxis,
	ApexYAxis,
} from 'ng-apexcharts';
import { Select2Data, Select2, Select2UpdateEvent } from 'ng-select2-component';
import { Observable } from 'rxjs';

import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { intlLocale } from '@core/i18n/localized-fields';
import { ORDER_STATUS_PILL } from '@core/orders/order-format';
import { pill, rupees, StockQuantityPipe } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { injectStoreLocationsQuery } from '@core/stores/store-location.gateway';
import { IBaseRow, ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { injectBlogsQuery } from '@data-access/queries/blog.queries';
import { injectCategoriesQuery } from '@data-access/queries/category.queries';
import {
	injectDashboardCustomersQuery,
	injectDashboardMonthlyRevenueQuery,
	injectDashboardOrdersQuery,
	injectDashboardRecentOrdersQuery,
	injectDashboardReviewsQuery,
	injectDashboardRevenueQuery,
	injectDashboardSalesByStoreQuery,
	injectDashboardStockQuery,
	injectDashboardTopProductsQuery,
} from '@data-access/queries/dashboard.queries';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { CurrencySymbolPipe as CurrencySymbolPipe_1, CurrencySymbolPipe } from '@shared/pipes/currency-symbol.pipe';
import { type PeriodChoice, type PeriodPreset, PeriodPicker } from '@shared/ui/period-picker/period-picker';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { Table } from '@shared/ui/table/table';

import type {
	DashboardMonthlyQuery,
	DashboardPeriodQuery,
	DashboardStockState,
	I18nString,
	PermissionCode,
} from '@saha-textile/contracts';

/** The Monthly Revenue chart's periods (da-period, 19 Dec 2026); the financial years are the company's own. */
export const CHART_PERIODS: readonly DashboardMonthlyQuery['period'][] = [
	'last_12_months',
	'this_fy',
	'last_fy',
	'custom',
];

/** A choice from the chart's period picker as the API reads it; anything else is the default 12 months. */
export function chartPeriodOf(choice: PeriodChoice): DashboardMonthlyQuery {
	const period = CHART_PERIODS.find((preset) => preset === choice.period) ?? 'last_12_months';
	return { period, ...(period === 'custom' ? { from: choice.from, to: choice.to } : {}) };
}

/** da-line: the grey of the dashed "same month last year" line, as drawn in the brief. */
const LAST_YEAR_GREY = '#8a9592';
/** The Total Orders and the red tiles' colours, so each line matches a figure already on the page. */
const ORDERS_COLOUR = '#ffa53b';
const RETURNS_COLOUR = '#ff6161';
/** Each line's thickness and dashes (revenue, last year, orders, returns), shared by the lines and their legend marks. */
const LINE_STYLES = [
	{ width: 4, dash: 0 },
	{ width: 2.5, dash: 6 },
	{ width: 3, dash: 0 },
	{ width: 3, dash: 0 },
];

/** One legend mark per line, in the series' order. */
const LINE_MARKS = LINE_STYLES.map((line) => legendLine(line.width, line.dash));

/**
 * A legend mark drawn as a short piece of the line it names: the series' colour (`currentColor`, set by the chart),
 * the same thickness and the same dashes, so each name matches its line at a glance (owner, 23 Dec 2026).
 */
export function legendLine(width: number, dash: number): () => string {
	const ends = dash ? `stroke-linecap="butt" stroke-dasharray="${dash} 3"` : 'stroke-linecap="round"';
	return () =>
		`<svg width="100%" height="100%" viewBox="0 0 28 28" aria-hidden="true"><line x1="1" y1="14" x2="22" y2="14" stroke="currentColor" stroke-width="${width}" ${ends}/></svg>`;
}

/**
 * What each widget needs, in one place so the template, the queries and the empty-page message
 * cannot disagree. The Stores tile counts the shop's active stores (Settings › Stores, so super
 * admin only). The `blog.index` widget lists the two newest blog posts from the blog API.
 */
const WIDGET_PERMISSIONS: readonly PermissionCode[] = [
	'dashboard.revenue',
	'dashboard.orders',
	'dashboard.customers',
	'dashboard.top_products',
	'dashboard.stock',
	'dashboard.reviews',
	'setting.index',
	'blog.index',
];

export interface ChartOptions {
	series: ApexAxisChartSeries;
	chart: ApexChart;
	xaxis: ApexXAxis;
	yaxis: ApexYAxis | ApexYAxis[];
	stroke: ApexStroke;
	tooltip: ApexTooltip;
	dataLabels: ApexDataLabels;
	fill: ApexFill;
	title: ApexTitleSubtitle;
	grid: ApexGrid;
	markers: ApexMarkers;
	legend: ApexLegend;
	responsive: ApexResponsive[];
}
@Component({
	selector: 'app-dashboard',
	templateUrl: './dashboard.html',
	styleUrls: ['./dashboard.scss'],
	providers: [CurrencySymbolPipe],
	imports: [
		PageWrapper,
		PeriodPicker,
		HasPermissionDirective,
		Select2,
		Table,
		RouterModule,
		NgbRating,
		SlicePipe,
		AdminDatePipe,
		TranslocoModule,
		CurrencySymbolPipe_1,
		StockQuantityPipe,
		AsyncPipe,
		ReadFailed,
	],
})
export class Dashboard {
	private renderer = inject(Renderer2);
	private platformId = inject(PLATFORM_ID);
	private document = inject<Document>(DOCUMENT);
	private router = inject(Router);
	private authStore = inject(AuthStore);
	private transloco = inject(TranslocoService);

	/** Hides nothing by itself: the template and queries read it, and the API decides. */
	private can(code: PermissionCode): boolean {
		return this.authStore.permissions().includes(code);
	}

	readonly hasAnyWidget = computed(() => WIDGET_PERMISSIONS.some((code) => this.can(code)));

	/** Brief 26 AT-D1: a shop-floor login (Staff: no dashboard, its own attendance) lands on My attendance. */
	private readonly staffHome = effect(() => {
		if (!this.hasAnyWidget() && this.can('attendance.use'))
			void this.router.navigateByUrl('/payroll/my-attendance', { replaceUrl: true });
	});

	readonly revenuePeriod = signal<DashboardPeriodQuery>({ period: 'last_12_months' });
	readonly ordersPeriod = signal<DashboardPeriodQuery>({ period: 'last_12_months' });
	private readonly topProductPeriod = signal<DashboardPeriodQuery>({ period: 'this_year' });
	private readonly stockCategory = signal<string | undefined>(undefined);

	private readonly revenueQuery = injectDashboardRevenueQuery(
		() => this.revenuePeriod(),
		() => this.can('dashboard.revenue'),
	);
	readonly revenue = computed(() => this.revenueQuery.data()?.revenueINR);

	private readonly ordersQuery = injectDashboardOrdersQuery(
		() => this.ordersPeriod(),
		() => this.can('dashboard.orders'),
	);
	readonly orderCount = computed(() => this.ordersQuery.data()?.orders);

	private readonly customersQuery = injectDashboardCustomersQuery(() => this.can('dashboard.customers'));
	readonly customerCount = computed(() => this.customersQuery.data()?.customers);

	/** da-period: the chart's own period, the last 12 months until another is picked. */
	readonly chartPeriod = signal<DashboardMonthlyQuery>({ period: 'last_12_months' });
	readonly chartChoices: readonly PeriodPreset[] = CHART_PERIODS;
	private readonly monthlyRevenueQuery = injectDashboardMonthlyRevenueQuery(
		() => this.chartPeriod(),
		() => this.can('dashboard.revenue'),
	);

	/** da-right: the last 12 months by store, each bar against the best one (at least a sliver, as drawn). */
	readonly salesByStoreQuery = injectDashboardSalesByStoreQuery(() => this.can('dashboard.revenue'));
	readonly salesByStore = computed(() => {
		const stores = this.salesByStoreQuery.data()?.stores ?? [];
		const best = Math.max(1, ...stores.map((row) => row.revenueINR));
		return stores.map((row) => ({
			...row,
			amount: rupees(row.revenueINR),
			share: Math.max(1, Math.round((row.revenueINR / best) * 100)),
		}));
	});
	readonly recentOrdersQuery = injectDashboardRecentOrdersQuery(() => this.can('dashboard.orders'));

	readonly topProductsQuery = injectDashboardTopProductsQuery(
		() => this.topProductPeriod(),
		() => this.can('dashboard.top_products'),
	);
	readonly topProducts = computed(() => this.topProductsQuery.data()?.items ?? []);

	readonly stockQuery = injectDashboardStockQuery(
		() => this.stockCategory(),
		() => this.can('dashboard.stock'),
	);

	private readonly reviewsQuery = injectDashboardReviewsQuery(() => this.can('dashboard.reviews'));
	readonly reviews = computed(() => this.reviewsQuery.data()?.items ?? []);

	private readonly blogsQuery = injectBlogsQuery(
		() => ({ status: 1, paginate: 2 }),
		() => this.can('blog.index'),
	);
	readonly blogs = computed(() => this.blogsQuery.data()?.data ?? []);

	/** The Stores tile: how many stores show on Contact Us. */
	private readonly storesQuery = injectStoreLocationsQuery(() => this.can('setting.index'));
	readonly activeStores = computed(() => (this.storesQuery.data() ?? []).filter((row) => row.store.active).length);

	private readonly categoriesQuery = injectCategoriesQuery(
		() => ({ type: 'product', status: 1 }),
		() => this.can('category.index'),
	);
	category$: Observable<Select2Data> = toObservable(
		computed(
			() =>
				this.categoriesQuery.data()?.data.map((res) => ({
					label: res?.name,
					value: res?.id,
					data: {
						name: res.name,
						slug: res.slug,
						image: res.category_icon ? res.category_icon.original_url : 'assets/images/category.png',
					},
				})) ?? [],
		),
	);

	readonly chart = viewChild<ElementRef>('chart');
	public chartOptions!: Partial<ChartOptions>;
	// The chart sits behind a permission, so its element may arrive after the data or never.
	private chartInstance?: { updateOptions: (o: unknown) => void; render: () => void };

	readonly topProductLoader = computed(() => this.topProductsQuery.isFetching());
	readonly productStockLoader = computed(() => this.stockQuery.isFetching());
	public isBrowser: boolean;

	public filter: Select2Data = [
		{
			value: 'today',
			label: 'Today',
		},
		{
			value: 'last_week',
			label: 'Last Week',
		},
		{
			value: 'last_month',
			label: 'Last Month',
		},
		{
			value: 'this_year',
			label: 'This Year',
		},
	];

	/**
	 * Signals, not plain objects: the query answers outside the render cycle, so a mutated object
	 * never reached a table when no other widget on the page happened to redraw it. Each update
	 * carries `rowActions` over because the table clears them for a role without the action.
	 */
	readonly orderTableConfig = signal<ITableConfig<IBaseRow & { order_number: string }>>({
		columns: [
			{ title: 'number', dataField: 'order_id', holds: 'number', html: true },
			{ title: 'date', dataField: 'created_at', holds: 'date', type: 'date', date_format: 'd MMM' },
			{ title: 'name', dataField: 'consumer_name', holds: 'person' },
			{ title: 'amount', dataField: 'total', holds: 'money', type: 'price' },
			// da-scroll: the column shows the order's status (it was headed "Payment").
			{ title: 'status', dataField: 'order_payment_status', holds: 'pill', html: true },
		],
		rowActions: [{ label: 'view', actionToPerform: 'view', icon: 'ri-eye-line', permission: 'order.edit' }],
		data: [],
		total: 0,
	});

	readonly productStockTableConfig = signal<ITableConfig<IBaseRow & { id: string }>>({
		columns: [
			{
				title: 'image',
				dataField: 'product_thumbnail',
				holds: 'picture',
				class: 'tbl-image',
				type: 'image',
				placeholder: 'assets/images/product.png',
			},
			{ title: 'name', dataField: 'name', holds: 'name' },
			{ title: 'quantity', dataField: 'quantity', holds: 'count' },
			{ title: 'stock', dataField: 'stock', holds: 'pill', html: true },
		],
		rowActions: [
			{
				label: 'edit',
				actionToPerform: 'edit',
				icon: 'ri-pencil-line',
				permission: 'product.edit',
			},
		],
		data: [],
		total: 0,
	});

	constructor() {
		const config = inject(NgbRatingConfig);
		const platformId = this.platformId;

		this.isBrowser = isPlatformBrowser(platformId);
		config.max = 5;
		config.readonly = true;

		// da-line (19 Dec 2026): revenue, the same month last year (grey, dashed), the number of orders on its own scale
		// and what credit notes gave back. Each legend entry turns its line off and on.
		effect(() => {
			const monthly = this.monthlyRevenueQuery.data();
			if (monthly) {
				const revenue = this.transloco.translate('dash_revenue');
				// The orders line reads the right-hand numbers; its name says so.
				const orders = this.transloco.translate('dash_orders_right_scale');
				this.chartOptions = {
					series: [
						{ name: revenue, data: monthly.months.map((row) => row.revenueINR), color: this.themeColor() },
						{
							name: this.transloco.translate('dash_same_month_last_year'),
							data: monthly.months.map((row) => row.lastYearRevenueINR),
							color: LAST_YEAR_GREY,
						},
						{ name: orders, data: monthly.months.map((row) => row.orders), color: ORDERS_COLOUR },
						{
							name: this.transloco.translate('dash_returns_refunds'),
							data: monthly.months.map((row) => row.returnsINR),
							color: RETURNS_COLOUR,
						},
					],
					yaxis: [
						{ seriesName: revenue },
						{ seriesName: revenue, show: false },
						{
							seriesName: orders,
							opposite: true,
							labels: { formatter: (value: number) => String(Math.round(value)) },
						},
						{ seriesName: revenue, show: false },
					],
					chart: {
						height: 350,
						type: 'line',
						dropShadow: {
							enabled: true,
							top: 10,
							left: 0,
							blur: 3,
							color: '#720f1e',
							opacity: 0.1,
						},
						zoom: {
							enabled: false,
						},
					},
					dataLabels: {
						enabled: false,
					},
					markers: {
						strokeWidth: 4,
						strokeColors: '#ffffff',
						hover: {
							size: 9,
						},
					},
					stroke: {
						curve: 'smooth',
						lineCap: 'butt',
						width: LINE_STYLES.map((line) => line.width),
						dashArray: LINE_STYLES.map((line) => line.dash),
					},
					grid: {
						xaxis: {
							lines: {
								show: true,
							},
						},
						yaxis: {
							lines: {
								show: false,
							},
						},
					},
					// One row of line marks over the chart, as drawn, not grouped by scale.
					legend: {
						show: true,
						position: 'top',
						// Centred, clear of the chart's ≡ menu in the top right corner.
						horizontalAlign: 'center',
						clusterGroupedSeries: false,
						// A 28px box per mark, the line drawn inside it with room before the name.
						markers: {
							size: 14,
							strokeWidth: 0,
							// ApexCharts draws one mark per series from an array (its legend reads customHTML[i]), though its
							// type names a single function; hence the cast through unknown.
							customHTML: LINE_MARKS as unknown as () => string,
						},
						itemMargin: { horizontal: 10, vertical: 4 },
						onItemClick: { toggleDataSeries: true },
					},
					// The right-hand orders scale keeps its room at every width (no negative right padding). A phone gets a
					// taller chart, so the legend's rows below it leave the lines their space, and smaller marks.
					responsive: [
						{
							breakpoint: 1200,
							options: {
								// A half-width chart has no room for the legend's row beside the ≡ menu.
								legend: { position: 'bottom' },
							},
						},
						{
							breakpoint: 767,
							options: {
								chart: {
									height: 320,
								},
							},
						},
						{
							breakpoint: 576,
							options: {
								yaxis: {
									labels: {
										show: false,
									},
								},
								legend: { markers: { size: 10 } },
							},
						},
					],
					xaxis: {
						categories: monthly.months.map((row) => this.monthLabel(row.month)),
						range: undefined,
						axisBorder: {
							offsetX: 0,
							show: false,
						},
						axisTicks: {
							show: false,
						},
					},
				};
				// Refresh the chart if already rendered; otherwise render now that options exist.
				if (this.chartInstance) {
					this.chartInstance.updateOptions(this.chartOptions);
				} else {
					void this.renderChart();
				}
			}
		});

		// The chart element may appear after the data, when the permission arrives later.
		effect(() => {
			if (this.chart()) void this.renderChart();
		});

		effect(() => {
			const items = this.recentOrdersQuery.data()?.items ?? [];
			const data = items.map((order) => ({
				id: order.id,
				order_number: order.orderNumber,
				order_id: `<span class="fw-bolder">#${order.orderNumber}</span>`,
				created_at: order.placedAt,
				consumer_name: order.customerName ?? '-',
				total: order.totalINR,
				// The orders list's own pill and wording for each status (brief ol02), so the two never differ.
				order_payment_status: pill(
					ORDER_STATUS_PILL[order.status],
					this.transloco.translate(`ord_status_${order.status}`),
				),
			}));
			this.orderTableConfig.update((config) => ({ ...config, data, total: items.length }));
		});

		effect(() => {
			const items = this.stockQuery.data()?.items ?? [];
			const data = items.map((row) => ({
				id: row.productId,
				product_thumbnail: row.thumbnailUrl ? { original_url: row.thumbnailUrl } : null,
				name: `${this.localized(row.title)} (${row.sku})`,
				quantity:
					row.soldBy === 'metre'
						? this.transloco.translate('unit_metres', { value: (row.quantity / 10).toFixed(1) })
						: row.quantity,
				stock: this.stockBadge(row.state),
			}));
			this.productStockTableConfig.update((config) => ({ ...config, data, total: items.length }));
		});
	}

	/** A product name in the language the admin is using, falling back to English. */
	localized(title: I18nString): string {
		return title[this.transloco.getActiveLang()] ?? title.en;
	}

	/** `2026-11` as "Nov '26", in the language the admin is using. */
	/**
	 * The chart library needs a real colour, so the revenue line reads the admin's theme colour
	 * (`--theme-color`, Brand Kit) when it draws; the theme's green until one is set.
	 */
	private themeColor(): string {
		const value = this.document.defaultView
			?.getComputedStyle(this.document.documentElement)
			.getPropertyValue('--theme-color')
			.trim();
		return value || '#0da487';
	}

	private monthLabel(month: string): string {
		const name = new Intl.DateTimeFormat(intlLocale(this.transloco.getActiveLang()), {
			month: 'short',
			timeZone: 'UTC',
		});
		return `${name.format(new Date(`${month}-01T00:00:00Z`))} '${month.slice(2, 4)}`;
	}

	private stockBadge(state: DashboardStockState): string {
		return `<div class="status-${state}"><span>${this.transloco.translate(state)}</span></div>`;
	}

	// Creates + renders the ApexChart exactly once, only when the element AND options exist.
	private async renderChart() {
		const element = this.chart()?.nativeElement;
		if (!isPlatformBrowser(this.platformId)) return;
		if (this.chartInstance || !element || !this.chartOptions) return;
		const ApexCharts = (await import('apexcharts')).default;
		// The data and the view can both request a chart while the chunk is loading.
		if (this.chartInstance || this.chart()?.nativeElement !== element) return;
		this.chartInstance = new ApexCharts(element, this.chartOptions);
		void this.chartInstance.render();
	}

	/** da-period: a complete choice from the chart's period picker. */
	pickChartPeriod(choice: PeriodChoice): void {
		this.chartPeriod.set(chartPeriodOf(choice));
	}

	/** da-top: the average price as the brief draws it, whole rupees in Indian grouping. */
	averagePrice(amount: number): string {
		return rupees(amount);
	}

	filterTopProduct(data: Select2UpdateEvent) {
		this.renderer.addClass(this.document.body, 'loader-none');
		this.topProductPeriod.set({ period: (data.value as DashboardPeriodQuery['period']) || 'this_year' });
	}

	// For Order

	onOrderActionClicked(action: ITableClickedAction) {
		if (action.actionToPerform == 'view') this.orderView(action.data as { order_number: string });
	}

	orderView(data: { order_number: string }) {
		void this.router.navigateByUrl(`/order/details/${data.order_number}`);
	}

	// For Products

	filterProduct(data: Select2UpdateEvent) {
		this.renderer.addClass(this.document.body, 'loader-none');
		this.stockCategory.set(data.value ? String(data.value) : undefined);
	}

	onProductActionClicked(action: ITableClickedAction) {
		if (action.actionToPerform == 'edit') this.productEdit(action.data as { id: string });
	}

	productEdit(data: { id: string }) {
		void this.router.navigateByUrl(`/product/edit/${data.id}`);
	}

	ngOnDestroy() {
		this.renderer.removeClass(this.document.body, 'loader-none');
	}
}
