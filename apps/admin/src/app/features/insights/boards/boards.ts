import { type CdkDragDrop, DragDropModule, moveItemInArray } from '@angular/cdk/drag-drop';
import { HttpErrorResponse } from '@angular/common/http';
import {
	Component,
	computed,
	DestroyRef,
	DOCUMENT,
	type ElementRef,
	inject,
	input,
	signal,
	viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateValue } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { INSIGHTS_PAGES, pageProblem } from '@core/accounts/page-refusals';
import { AdminRolesGateway } from '@core/admin-roles/admin-roles.gateway';
import { INSIGHT_KEYS, type InsightParams, InsightsGateway } from '@core/insights/insights.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { InsMenu, type InsMenuItem } from '@shared/ui/ins-menu/ins-menu';

import { InsSavedChart } from '../builder/saved-chart';
import { InsCard } from '../ins-card/ins-card';
import { WIDGETS, widgetAllowed } from '../widgets';

import type {
	InsightAccessResponse,
	InsightBoard,
	InsightBoardCard,
	InsightCardSize,
	InsightOpenTo,
	InsightPreset,
	SaveInsightBoardRequest,
} from '@saha-textile/contracts';

/** A board's own dates, or the page's. */
export const BOARD_DATES: ReadonlyArray<'page' | InsightPreset> = [
	'page',
	'today',
	'last_7_days',
	'last_30_days',
	'this_month',
	'last_month',
	'this_quarter',
	'this_fy',
];
export const CARD_SIZES: readonly InsightCardSize[] = ['s', 'm', 'l', 'xl'];
/** "Shop screen" refreshes its figures this often (brief B2). */
export const SHOP_SCREEN_MS = 5 * 60_000;
export const MAX_CARDS = 40;

/** What a board's save sends, from the board as it is now with some fields changed. */
export function boardRequest(
	board: InsightBoard,
	change: Partial<SaveInsightBoardRequest> = {},
): SaveInsightBoardRequest {
	return {
		name: board.name,
		cards: board.cards,
		dates: board.dates,
		openTo: board.openTo,
		roleIds: board.roleIds,
		home: board.home,
		revision: board.revision,
		...change,
	};
}

/**
 * My boards (brief B2): a person's own pages of charts. Any Everyday or Deep dive chart, or one built
 * in the chart builder, sits on a 12-column grid in four sizes; the ⋮⋮ handle moves a card. A board
 * follows the page's dates or keeps its own, can be shared with roles or everyone, can be the person's
 * Insights home, and "Shop screen" shows it full screen and refreshes it every 5 minutes.
 */
@Component({
	selector: 'app-ins-boards',
	imports: [TranslocoModule, DragDropModule, RouterLink, Select2, InsCard, InsSavedChart, InsMenu],
	templateUrl: './boards.html',
})
export class InsBoards {
	private readonly gateway = inject(InsightsGateway);
	private readonly roles = inject(AdminRolesGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly client = inject(QueryClient);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly page = inject(DOCUMENT);

	readonly access = input<InsightAccessResponse | null>(null);
	/** The page's filter bar. */
	readonly params = input<InsightParams>({});

	readonly screen = viewChild<ElementRef<HTMLElement>>('screen');
	readonly sizes = CARD_SIZES;
	readonly dateChoices = BOARD_DATES;
	/**
	 * The admin's words once they have loaded, and again after every language switch. The dropdowns' labels are built
	 * from them: following only the language left the keys themselves (`ins_dim_kind`) in a dropdown drawn before the
	 * words arrived, as on a page opened straight from its address (the theme dropdowns of d47c83d92).
	 */
	private readonly loaded = toSignal(this.transloco.selectTranslation(), { initialValue: null });
	/** "Dates" beside the board's name, as the theme dropdown (brief "Dropdowns, alerts and screen polish"). */
	readonly dateOptions = computed<Select2Data>(() => {
		this.loaded();
		return this.dateChoices.map((choice) => ({
			value: choice,
			label: this.transloco.translate(choice === 'page' ? 'ins_board_follows_page' : `ins_preset_${choice}`),
		}));
	});
	readonly chosen = signal<string | null>(this.route.snapshot.queryParamMap.get('board'));
	readonly adding = signal<{ x: number; y: number; items: InsMenuItem[] } | null>(null);
	readonly settingsOpen = signal(false);
	readonly shopScreen = signal(false);
	readonly busy = signal(false);
	private timer: ReturnType<typeof setInterval> | null = null;

	readonly boards = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.boards,
		queryFn: () => firstValueFrom(this.gateway.boards()),
	}));
	readonly charts = injectQuery(() => ({
		queryKey: INSIGHT_KEYS.charts,
		queryFn: () => firstValueFrom(this.gateway.charts()),
	}));
	readonly roleList = injectQuery(() => ({
		queryKey: ['admin-roles'],
		queryFn: () => firstValueFrom(this.roles.list()),
		enabled: this.settingsOpen() && this.board()?.openTo === 'roles',
	}));

	/** The board on screen: the one chosen, else the person's home board, else the first. */
	readonly board = computed<InsightBoard | null>(() => {
		const items = this.boards.data()?.items ?? [];
		const chosen = this.chosen();
		return (
			items.find((item) => item.id === chosen) ?? items.find((item) => item.home && item.mine) ?? items[0] ?? null
		);
	});

	readonly chartsById = computed(() => new Map((this.charts.data()?.items ?? []).map((chart) => [chart.id, chart])));

	/** The dates every card on the board reads. */
	readonly boardParams = computed<InsightParams>(() => {
		const board = this.board();
		if (!board || board.dates === 'page') return this.params();
		return { ...this.params(), preset: board.dates, from: null, to: null, season: null };
	});

	constructor() {
		const done = () => this.shopScreen.set(!!this.page.fullscreenElement);
		this.page.addEventListener('fullscreenchange', done);
		inject(DestroyRef).onDestroy(() => {
			this.page.removeEventListener('fullscreenchange', done);
			this.stopRefreshing();
		});
	}

	/** A new choice of dates saves the board; the dropdown showing the board's own dates again does nothing. */
	pickDates(board: InsightBoard, value: Select2UpdateValue): void {
		if (typeof value === 'string' && value !== board.dates)
			void this.save(board, { dates: value as InsightBoard['dates'] });
	}

	choose(id: string): void {
		this.chosen.set(id);
		void this.router.navigate([], {
			relativeTo: this.route,
			queryParams: { board: id },
			queryParamsHandling: 'merge',
			replaceUrl: true,
		});
	}

	/** Saves a change; a board someone else changed meanwhile is read again and the change is not lost silently. */
	async save(board: InsightBoard, change: Partial<SaveInsightBoardRequest>): Promise<InsightBoard | null> {
		this.busy.set(true);
		try {
			const saved = await firstValueFrom(this.gateway.saveBoard(board.id, boardRequest(board, change)));
			this.client.setQueryData(INSIGHT_KEYS.boards, (now: { items: InsightBoard[] } | undefined) => ({
				items: (now?.items ?? []).map((item) => (item.id === saved.id ? saved : item)),
			}));
			return saved;
		} catch (error) {
			const stale = error instanceof HttpErrorResponse && error.status === 409;
			this.notifier.showError(
				stale
					? this.transloco.translate(lostCodeOf(error) ?? 'ins_board_changed')
					: pageProblem(error, this.transloco, INSIGHTS_PAGES),
			);
			if (stale) void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.boards });
			return null;
		} finally {
			this.busy.set(false);
		}
	}

	async create(): Promise<void> {
		try {
			const name = this.transloco.translate('ins_new_board_name');
			const saved = await firstValueFrom(
				this.gateway.saveBoard(null, {
					name,
					cards: [],
					dates: 'page',
					openTo: 'me',
					roleIds: [],
					home: false,
				}),
			);
			await this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.boards });
			this.choose(saved.id);
			this.settingsOpen.set(true);
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
		}
	}

	async remove(board: InsightBoard): Promise<void> {
		if (!this.page.defaultView?.confirm(this.transloco.translate('ins_board_delete_confirm', { name: board.name })))
			return;
		try {
			await firstValueFrom(this.gateway.deleteBoard(board.id));
			this.chosen.set(null);
			this.settingsOpen.set(false);
			await this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.boards });
		} catch (error) {
			this.notifier.showError(pageProblem(error, this.transloco, INSIGHTS_PAGES));
		}
	}

	drop(board: InsightBoard, event: CdkDragDrop<InsightBoardCard[]>): void {
		if (event.previousIndex === event.currentIndex) return;
		const cards = [...board.cards];
		moveItemInArray(cards, event.previousIndex, event.currentIndex);
		void this.save(board, { cards });
	}

	resize(board: InsightBoard, card: InsightBoardCard, size: InsightCardSize): void {
		void this.save(board, { cards: board.cards.map((item) => (item.id === card.id ? { ...item, size } : item)) });
	}

	removeCard(board: InsightBoard, card: InsightBoardCard): void {
		void this.save(board, { cards: board.cards.filter((item) => item.id !== card.id) });
	}

	/** ＋ Add: every ready-made chart this person may see, then their built charts. */
	openAdd(event: MouseEvent): void {
		const access = this.access();
		const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
		const items: InsMenuItem[] = WIDGETS.filter(
			(widget) => widget.id !== 'E1' && (!access || widgetAllowed(widget, access)),
		).map((widget) => ({
			key: `widget:${widget.id}`,
			icon: widget.group === 'E' ? 'ri-bar-chart-2-line' : 'ri-line-chart-line',
			label: `ins_${widget.id.toLowerCase()}_title`,
		}));
		const built = this.charts.data()?.items ?? [];
		if (built.length)
			items.push(
				'divider',
				...built.map((chart) => ({
					key: `chart:${chart.id}`,
					icon: 'ri-artboard-line',
					label: 'ins_built_chart',
					text: chart.name,
				})),
			);
		this.adding.set({ x: box.left, y: box.top, items });
	}

	add(board: InsightBoard, key: string): void {
		this.adding.set(null);
		if (board.cards.length >= MAX_CARDS) {
			this.notifier.showError(this.transloco.translate('ins_board_full', { count: MAX_CARDS }));
			return;
		}
		const [kind, id] = key.split(':') as [string, string];
		const card: InsightBoardCard = {
			id: `card-${Date.now().toString(36)}`,
			widget: kind === 'widget' ? (id as InsightBoardCard['widget']) : null,
			chartId: kind === 'chart' ? id : null,
			size: 'm',
		};
		void this.save(board, { cards: [...board.cards, card] });
	}

	setOpenTo(board: InsightBoard, openTo: InsightOpenTo): void {
		void this.save(board, { openTo, roleIds: openTo === 'roles' ? board.roleIds : [] });
	}

	toggleRole(board: InsightBoard, roleId: string): void {
		const roleIds = board.roleIds.includes(roleId)
			? board.roleIds.filter((id) => id !== roleId)
			: [...board.roleIds, roleId];
		void this.save(board, { roleIds });
	}

	rename(board: InsightBoard, name: string): void {
		const trimmed = name.trim();
		if (trimmed && trimmed !== board.name) void this.save(board, { name: trimmed.slice(0, 80) });
	}

	/** Shop screen: the board full screen, its figures refreshed every 5 minutes, for a TV in the stock room. */
	async startShopScreen(): Promise<void> {
		const element = this.screen()?.nativeElement;
		try {
			await element?.requestFullscreen();
		} catch {
			// A browser that refuses full screen still gets the refreshing board.
		}
		this.shopScreen.set(true);
		this.stopRefreshing();
		this.timer = setInterval(
			() => void this.client.invalidateQueries({ queryKey: INSIGHT_KEYS.all }),
			SHOP_SCREEN_MS,
		);
	}

	async stopShopScreen(): Promise<void> {
		this.stopRefreshing();
		this.shopScreen.set(false);
		if (this.page.fullscreenElement) await this.page.exitFullscreen();
	}

	private stopRefreshing(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
	}

	chartName(id: string | null): string {
		return id ? (this.chartsById().get(id)?.name ?? this.transloco.translate('ins_chart_gone')) : '';
	}

	view(): { width: number; height: number } {
		const window = this.page.defaultView as Window;
		return { width: window.innerWidth, height: window.innerHeight };
	}
}
