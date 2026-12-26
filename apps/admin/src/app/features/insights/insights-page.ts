import { HttpErrorResponse } from '@angular/common/http';
import { Component, computed, DestroyRef, DOCUMENT, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbNavModule } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { INSIGHTS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { ChartTokensStore } from '@core/insights/chart-tokens';
import { INSIGHT_TABS } from '@core/insights/insights-constants';
import { InsightsState, savedDates } from '@core/insights/insights-state';
import { INSIGHT_KEYS, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { InsMenu, type InsMenuItem } from '@shared/ui/ins-menu/ins-menu';

import { InsBoards } from './boards/boards';
import { InsCustomerMap } from './customer-map/customer-map';
import { InsFilterBar } from './filter-bar/filter-bar';
import { InsGlobe } from './globe/ins-globe';
import { InsCard, TILES } from './ins-card/ins-card';
import { InsReports } from './reports/reports';
import { type SayLine, sayLines } from './say';
import { DEEP_GROUPS, TAB_CARDS, type TabCard, WIDGET_BY_ID, widgetAllowed } from './widgets';

import type { InsightTab } from '@saha-textile/contracts';

/** Grid classes for a card's width on the 12-column grid: full width on phones, as drawn from tablets up. */
export const SPAN_CLASS: Readonly<Record<TabCard['span'], string>> = {
	12: 'col-12',
	8: 'col-12 col-xl-8',
	6: 'col-12 col-lg-6',
	4: 'col-12 col-md-6 col-xl-4',
};

/**
 * Admin › Insights (brief "The screen"): the tabs, the filter bar, and each tab's cards. The Overview
 * adds the plain-words strip and the six number tiles; the Deep dive holds groups A to G; My boards
 * and Reports are the builders' pages. Everything follows the filter bar, and the page address holds it.
 */
@Component({
	selector: 'app-insights-page',
	imports: [
		TranslocoModule,
		NgbNavModule,
		RouterLink,
		PageWrapper,
		ExportMenu,
		InsMenu,
		InsFilterBar,
		InsCard,
		InsBoards,
		InsCustomerMap,
		InsReports,
		InsGlobe,
	],
	providers: [InsightsState],
	templateUrl: './insights-page.html',
})
export class InsightsPage {
	readonly state = inject(InsightsState);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(InsightsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly client = inject(QueryClient);
	readonly colours = inject(ChartTokensStore);
	private readonly page = inject(DOCUMENT);

	readonly groups = DEEP_GROUPS;
	readonly span = SPAN_CLASS;
	readonly lang = toSignal(this.transloco.langChanges$, { initialValue: this.transloco.getActiveLang() });
	readonly tab = toSignal(
		this.route.paramMap.pipe(map((params) => (params.get('tab') ?? 'overview') as InsightTab)),
		{ initialValue: 'overview' as InsightTab },
	);
	readonly now = signal(Date.now());
	readonly boardMenu = signal<{ x: number; y: number; items: InsMenuItem[] } | null>(null);

	readonly access = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.access,
		queryFn: () => firstValueFrom(this.gateway.access()),
	}));

	/** The tabs this person may open, in the brief's order. */
	readonly tabs = computed(() => {
		const allowed = this.access.data()?.tabs ?? [];
		return INSIGHT_TABS.filter((tab) => allowed.includes(tab));
	});

	readonly denied = computed(() => {
		const error = this.access.error();
		return (
			(error instanceof HttpErrorResponse && error.status === 403) ||
			(this.access.isSuccess() && this.tabs().length === 0)
		);
	});

	readonly overview = injectQuery(() => {
		const params = this.state.params();
		return {
			queryKey: INSIGHT_KEYS.read('overview', params),
			queryFn: () => firstValueFrom(this.gateway.read('overview', params)),
			enabled: this.tabs().length > 0,
			placeholderData: keepPreviousData,
		};
	});

	readonly restock = injectQuery(() => {
		const params = this.state.params();
		return {
			queryKey: INSIGHT_KEYS.read('stock/restock', params),
			queryFn: () => firstValueFrom(this.gateway.read('stock/restock', params)),
			enabled: this.tab() === 'overview' && this.tabs().includes('overview'),
		};
	});

	readonly rising = injectQuery(() => {
		const params = this.state.params();
		return {
			queryKey: INSIGHT_KEYS.read('products/rising', params),
			queryFn: () => firstValueFrom(this.gateway.read('products/rising', params)),
			enabled: this.tab() === 'overview' && this.tabs().includes('overview'),
		};
	});

	readonly say = computed<SayLine[]>(() => {
		this.lang();
		return sayLines(
			(key, params) => this.transloco.translate(key, params),
			this.lang(),
			this.state.dates().compare,
			this.overview.data(),
			this.restock.data(),
			this.rising.data(),
		);
	});

	/** The cards of the tab, less those whose figures this person may not see. */
	readonly cards = computed<TabCard[]>(() => {
		const access = this.access.data();
		const tab = this.tab() as keyof typeof TAB_CARDS;
		return access
			? (TAB_CARDS[tab] ?? []).filter((card) => widgetAllowed(WIDGET_BY_ID.get(card.id) as never, access))
			: [];
	});

	readonly deepCards = computed(() => {
		const access = this.access.data();
		return access
			? this.groups.map((group) => ({
					key: group.key,
					widgets: group.widgets.filter((id) => widgetAllowed(WIDGET_BY_ID.get(id) as never, access)),
				}))
			: [];
	});

	constructor() {
		const read = (key: string) => this.route.snapshot.queryParamMap.get(key);
		this.state.fromQuery(read, savedDates(this.storage()));
		// The page address follows the filter bar, so a copied link opens the same view.
		effect(() => {
			const query = this.state.toQuery();
			untracked(
				() => void this.router.navigate([], { relativeTo: this.route, queryParams: query, replaceUrl: true }),
			);
		});
		// An address naming a tab this person may not open goes to their first tab.
		effect(() => {
			const tabs = this.tabs();
			const tab = this.tab();
			if (tabs.length && !tabs.includes(tab)) untracked(() => this.go(tabs[0] as InsightTab));
		});
		const timer = setInterval(() => this.now.set(Date.now()), 60_000);
		inject(DestroyRef).onDestroy(() => clearInterval(timer));
	}

	private storage(): Storage | null {
		try {
			return this.page.defaultView?.localStorage ?? null;
		} catch {
			return null;
		}
	}

	/** Every tab has its own address, the Overview too (/insights/overview), so the menu marks the tab you are on. */
	go(tab: string): void {
		void this.router.navigate(['/insights', tab], { queryParams: this.state.toQuery() });
	}

	setPatterns(on: boolean): void {
		this.colours.setPatterns(on);
	}

	/** Export ▾ in the title bar: the six figures of the dates picked, with the compare figures. */
	readonly summary = (): ExportSource | null => {
		const data = this.overview.data();
		if (!data) return null;
		const w = (key: string) => this.transloco.translate(key);
		return {
			fileName: `insights-${data.range.from}-${data.range.to}`,
			title: w('ins_title'),
			header: [w('ins_figure'), w('ins_series_this_period'), w('ins_compare_column')],
			rows: TILES.map((tile) => [
				w(`ins_tile_${tile.key}`),
				data.totals[tile.key],
				data.compareTotals ? data.compareTotals[tile.key] : null,
			]),
			filters: [{ label: w('ins_dates'), period: { from: data.range.from, to: data.range.to } }],
			area: 'other',
		};
	};

	/** ＋ Add to my board: this tab's cards onto one of the person's boards, or a new one. */
	async openBoardMenu(event: MouseEvent): Promise<void> {
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		try {
			const boards = await this.client.fetchQuery({
				queryKey: INSIGHT_KEYS.boards,
				queryFn: () => firstValueFrom(this.gateway.boards()),
			});
			const items: InsMenuItem[] = boards.items
				.filter((board) => board.mine)
				.map((board) => ({ key: board.id, icon: 'ri-layout-grid-line', label: 'ins_board', text: board.name }));
			items.push('divider', { key: 'new', icon: 'ri-add-line', label: 'ins_new_board' });
			this.boardMenu.set({ x: box.right - 240, y: box.bottom + 4, items });
		} catch {
			this.notifier.showError(this.transloco.translate('ins_load_failed'));
		}
	}

	async addTabToBoard(key: string): Promise<void> {
		this.boardMenu.set(null);
		const widgets =
			this.tab() === 'deep'
				? this.deepCards().flatMap((group) => group.widgets)
				: this.cards().map((card) => card.id);
		const stamp = Date.now().toString(36);
		const cards = widgets.map((widget, index) => ({
			id: `card-${stamp}-${index}`,
			widget,
			chartId: null,
			size: 'm' as const,
		}));
		const boards =
			(
				this.client.getQueryData(INSIGHT_KEYS.boards) as
					| {
							items: Array<{
								id: string;
								name: string;
								cards: never[];
								dates: never;
								openTo: 'me' | 'roles' | 'all';
								roleIds: string[];
								home: boolean;
								revision: number;
							}>;
					  }
					| undefined
			)?.items ?? [];
		const board = boards.find((item) => item.id === key);
		try {
			const saved = await firstValueFrom(
				board
					? this.gateway.saveBoard(board.id, {
							name: board.name,
							cards: [...board.cards, ...cards].slice(0, 40),
							dates: board.dates,
							openTo: board.openTo,
							roleIds: board.roleIds,
							home: board.home,
							revision: board.revision,
						})
					: this.gateway.saveBoard(null, {
							name: this.transloco.translate(`ins_tab_${this.tab()}`),
							cards: cards.slice(0, 40),
							dates: 'page',
							openTo: 'me',
							roleIds: [],
							home: false,
						}),
			);
			void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.boards });
			this.notifier.showSuccess(this.transloco.translate('ins_added_to_board', { name: saved.name }));
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
		}
	}

	view(): { width: number; height: number } {
		const window = this.page.defaultView as Window;
		return { width: window.innerWidth, height: window.innerHeight };
	}
}
