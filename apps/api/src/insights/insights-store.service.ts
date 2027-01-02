import { randomUUID } from 'node:crypto';

import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
	INSIGHT_COST_MEASURES,
	INSIGHT_SOURCE_COST_MEASURES,
	type InsightBuilderMeasure,
	type CreateInsightNoteRequest,
	type InsightAccessResponse,
	type InsightBoard,
	type InsightBoardsResponse,
	type InsightChartsResponse,
	type InsightNote,
	type InsightNotesResponse,
	type InsightQuery,
	type InsightRebuildResponse,
	type InsightSavedChart,
	type InsightSeason,
	type InsightSettings,
	type SaveInsightBoardRequest,
	type SaveInsightChartRequest,
	type SaveInsightSettingsRequest,
} from '@saha-textile/contracts';
import { InsightStaleRevisionError, type TransactionManagerPort } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { addingOnce } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';
import { checkDay } from '../date-rules/check-day';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { changedFields, NO_SETTINGS_LOG, SettingsLog, type SettingsSteps } from '../infra/settings-log';
import { InsightsContext, type InsightsContextApi, type InsightViewer } from './insights-context';
import { TRANSACTION_MANAGER } from '../infra/tokens';

type Shared = { ownerId: string; openTo: 'me' | 'roles' | 'all'; roleIds: string[] };

/** Whether a saved chart or board is open to this viewer: their own, everyone's, one of their roles', or the Administrator. */
export function canSee(item: Shared, viewer: Pick<InsightViewer, 'userId' | 'admin' | 'roleIds'>): boolean {
	if (item.ownerId === viewer.userId || viewer.admin || item.openTo === 'all') return true;
	return item.openTo === 'roles' && item.roleIds.some((role) => viewer.roleIds.includes(role));
}

/** Only the maker, or someone who manages Insights, changes or removes a shared item. */
function canChange(item: Pick<Shared, 'ownerId'>, viewer: InsightViewer): boolean {
	return item.ownerId === viewer.userId || viewer.permissions.has('insights.manage');
}

/** Numbers that need what goods cost: the sales ones and stock value and purchase spend. */
const COST_MEASURES: readonly InsightBuilderMeasure[] = [...INSIGHT_COST_MEASURES, ...INSIGHT_SOURCE_COST_MEASURES];

const stale = () => new ConflictException(codedRefusal('stale_revision', 'Someone else saved this first', 'revision'));
const notYours = () => new ForbiddenException(codedRefusal('insights_not_yours', 'Only its maker can change this'));

/** Settings › Insights, day notes, saved charts and boards. */
@Injectable()
export class InsightsStoreService {
	private readonly logger = new Logger('Insights');

	constructor(
		@Inject(InsightsContext) private readonly ctx: InsightsContextApi,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check' | 'checkRange'> | null = null,
		/** The edit log; a service made by hand writes none, and the app always wires it. */
		@Inject(SettingsLog) private readonly log: SettingsSteps = NO_SETTINGS_LOG,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	private get repo() {
		return this.ctx.repo;
	}

	private async save<T>(work: () => Promise<T>): Promise<T> {
		try {
			return await work();
		} catch (error) {
			if (error instanceof InsightStaleRevisionError) throw stale();
			throw error;
		}
	}

	/* ------------------------------------------------- access, settings ---- */

	async access(principal: AuthenticatedPrincipal | undefined): Promise<InsightAccessResponse> {
		const viewer = await this.ctx.viewer(principal);
		return {
			tabs: viewer.tabs,
			cost: viewer.permissions.has('stock.cost'),
			accounts: viewer.permissions.has('accounts.index'),
			create: viewer.permissions.has('insights.create'),
			export: viewer.permissions.has('insights.export'),
			manage: viewer.permissions.has('insights.manage'),
			attributes: await this.repo.attributes(),
			settings: viewer.settings,
		};
	}

	async saveSettings(
		principal: AuthenticatedPrincipal | undefined,
		input: SaveInsightSettingsRequest,
	): Promise<InsightSettings> {
		const viewer = await this.ctx.viewer(principal);
		await this.checkSeasons(principal, viewer.settings.seasons, input.seasons);
		const { before, saved } = await this.save(() =>
			this.log.step(
				{
					action: 'settings.insights.update',
					entityType: 'insights_settings',
					by: viewer.userId,
					retentionTier: 'financial_security',
				},
				async (context) => {
					const stored = await this.repo.settings(context);
					const kept = await this.repo.saveSettings(input, viewer.name, this.ctx.now(), context);
					return { result: { before: stored, saved: kept }, diffs: changedFields(stored, kept) };
				},
			),
		);
		const rebuild =
			before.kindLevel !== saved.kindLevel ||
			JSON.stringify(before.attributeRoles) !== JSON.stringify(saved.attributeRoles);
		// Kinds and fabric, colour and occasion are written into the summaries, so they are rewritten.
		if (rebuild) {
			void this.repo
				.refresh({ mode: 'all', settings: saved, now: this.ctx.now() })
				.catch((error: unknown) =>
					this.logger.error(`Insights rebuild after settings failed: ${String(error)}`),
				);
		}
		return saved;
	}

	/** The two days of each season that is new or changed; the others stay as they are. */
	private async checkSeasons(
		principal: AuthenticatedPrincipal | undefined,
		before: readonly InsightSeason[],
		next: readonly InsightSeason[],
	): Promise<void> {
		for (const [index, { id, from, to }] of next.entries()) {
			await this.dates?.checkRange(
				{ from: 'insightSeason.from', to: 'insightSeason.to' },
				{ from, to },
				{
					person: datePersonOf(principal),
					now: this.ctx.now(),
					saved: before.find((season) => season.id === id),
					paths: { from: `seasons.${index}.from`, to: `seasons.${index}.to` },
				},
			);
		}
	}

	async rebuild(principal: AuthenticatedPrincipal | undefined): Promise<InsightRebuildResponse> {
		const viewer = await this.ctx.viewer(principal);
		const now = this.ctx.now();
		const result = await this.repo.refresh({ mode: 'all', settings: viewer.settings, now });
		return { ...result, refreshedAt: now.toISOString() };
	}

	/* ------------------------------------------------------------- notes ---- */

	async notes(principal: AuthenticatedPrincipal | undefined, query: InsightQuery): Promise<InsightNotesResponse> {
		const viewer = await this.ctx.viewer(principal);
		const { range } = this.ctx.resolve(query, viewer);
		const notes = await this.repo.notes(range);
		return { items: notes.map(({ createdById, ...note }) => ({ ...note, mine: createdById === viewer.userId })) };
	}

	async addNote(
		principal: AuthenticatedPrincipal | undefined,
		input: CreateInsightNoteRequest,
	): Promise<InsightNote> {
		await checkDay(this.dates, 'insightNote.day', input.day, principal, { now: this.ctx.now() });
		const viewer = await this.ctx.viewer(principal);
		const note = {
			id: `note_${randomUUID()}`,
			day: input.day,
			text: input.text,
			by: viewer.name,
			createdAt: this.ctx.now().toISOString(),
		};
		await addingOnce(
			this.transactions,
			'insightNote',
			() => this.repo.addNote({ ...note, createdById: viewer.userId }),
			() => note,
		);
		return { ...note, mine: true };
	}

	/** One note, as the list shows it: the second answer to a save of it. */
	async noteAdded(principal: AuthenticatedPrincipal | undefined, id: string): Promise<InsightNote> {
		const viewer = await this.ctx.viewer(principal);
		const { createdById, ...note } = stillThere(await this.repo.note(id));
		return { ...note, mine: createdById === viewer.userId };
	}

	async deleteNote(principal: AuthenticatedPrincipal | undefined, id: string): Promise<void> {
		const viewer = await this.ctx.viewer(principal);
		const note = await this.repo.note(id);
		if (!note) throw new NotFoundException(codedRefusal('insights_note_gone', 'That note is no longer there'));
		if (!canChange({ ownerId: note.createdById }, viewer)) throw notYours();
		await this.repo.deleteNote(id);
	}

	/* ------------------------------------------------------------ charts ---- */

	private checkSpec(viewer: InsightViewer, input: SaveInsightChartRequest): void {
		const measures = [input.spec.measure, input.spec.second ?? input.spec.measure];
		if (measures.some((measure) => COST_MEASURES.includes(measure))) this.ctx.need(viewer, 'stock.cost');
		if (input.spec.source === 'costs') this.ctx.need(viewer, 'accounts.index');
	}

	private async chartsFor(
		charts: readonly Omit<InsightSavedChart, 'mine'>[],
		viewer: InsightViewer,
	): Promise<InsightSavedChart[]> {
		const named = await this.ctx.owned(charts);
		return named.map((chart) => ({ ...chart, mine: chart.ownerId === viewer.userId }));
	}

	private async chartFor(chart: Omit<InsightSavedChart, 'mine'>, viewer: InsightViewer): Promise<InsightSavedChart> {
		const [shown] = await this.chartsFor([chart], viewer);
		return shown as InsightSavedChart;
	}

	async charts(principal: AuthenticatedPrincipal | undefined): Promise<InsightChartsResponse> {
		const viewer = await this.ctx.viewer(principal);
		const charts = await this.repo.charts();
		return {
			items: await this.chartsFor(
				charts.filter((chart) => canSee(chart, viewer)),
				viewer,
			),
		};
	}

	async createChart(
		principal: AuthenticatedPrincipal | undefined,
		input: SaveInsightChartRequest,
	): Promise<InsightSavedChart> {
		const viewer = await this.ctx.viewer(principal);
		this.checkSpec(viewer, input);
		const saved = await addingOnce(
			this.transactions,
			'insightChart',
			() =>
				this.repo.saveChart(
					`chart_${randomUUID()}`,
					{ ...input, revision: undefined },
					{ id: viewer.userId, name: viewer.name },
					this.ctx.now(),
				),
			(added) => ({ id: added.id }),
		);
		return { ...saved, mine: true };
	}

	/** One saved chart, as the list shows it: the second answer to a save of it. */
	async chartAdded(principal: AuthenticatedPrincipal | undefined, id: string): Promise<InsightSavedChart> {
		const viewer = await this.ctx.viewer(principal);
		return this.chartFor(stillThere(await this.repo.chart(id)), viewer);
	}

	async updateChart(
		principal: AuthenticatedPrincipal | undefined,
		id: string,
		input: SaveInsightChartRequest,
	): Promise<InsightSavedChart> {
		const viewer = await this.ctx.viewer(principal);
		this.checkSpec(viewer, input);
		const existing = await this.repo.chart(id);
		if (!existing)
			throw new NotFoundException(codedRefusal('insights_chart_gone', 'That chart is no longer there'));
		if (!canChange(existing, viewer)) throw notYours();
		const saved = await this.save(() =>
			this.repo.saveChart(id, input, { id: viewer.userId, name: viewer.name }, this.ctx.now()),
		);
		return this.chartFor(saved, viewer);
	}

	async deleteChart(principal: AuthenticatedPrincipal | undefined, id: string): Promise<void> {
		const viewer = await this.ctx.viewer(principal);
		const existing = await this.repo.chart(id);
		if (!existing)
			throw new NotFoundException(codedRefusal('insights_chart_gone', 'That chart is no longer there'));
		if (!canChange(existing, viewer)) throw notYours();
		await this.repo.deleteChart(id);
	}

	/* ------------------------------------------------------------ boards ---- */

	private async boardsFor(
		boards: readonly (Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] })[],
		viewer: InsightViewer,
	): Promise<InsightBoard[]> {
		const named = await this.ctx.owned(boards);
		return named.map(({ homeFor, ...board }) => ({
			...board,
			mine: board.ownerId === viewer.userId,
			home: homeFor.includes(viewer.userId),
		}));
	}

	private async boardFor(
		board: Omit<InsightBoard, 'mine' | 'home'> & { homeFor: string[] },
		viewer: InsightViewer,
	): Promise<InsightBoard> {
		const [shown] = await this.boardsFor([board], viewer);
		return shown as InsightBoard;
	}

	async boards(principal: AuthenticatedPrincipal | undefined): Promise<InsightBoardsResponse> {
		const viewer = await this.ctx.viewer(principal);
		const boards = await this.repo.boards();
		return {
			items: await this.boardsFor(
				boards.filter((board) => canSee(board, viewer)),
				viewer,
			),
		};
	}

	async createBoard(
		principal: AuthenticatedPrincipal | undefined,
		input: SaveInsightBoardRequest,
	): Promise<InsightBoard> {
		const viewer = await this.ctx.viewer(principal);
		const { home, ...rest } = input;
		const saved = await addingOnce(
			this.transactions,
			'insightBoard',
			() =>
				this.repo.saveBoard(
					`board_${randomUUID()}`,
					{ ...rest, revision: undefined, homeFor: home ? [viewer.userId] : [] },
					{ id: viewer.userId, name: viewer.name },
					this.ctx.now(),
				),
			(added) => ({ id: added.id }),
		);
		return this.boardFor(saved, viewer);
	}

	/** One board, as the list shows it: the second answer to a save of it. */
	async boardAdded(principal: AuthenticatedPrincipal | undefined, id: string): Promise<InsightBoard> {
		const viewer = await this.ctx.viewer(principal);
		return this.boardFor(stillThere(await this.repo.board(id)), viewer);
	}

	async updateBoard(
		principal: AuthenticatedPrincipal | undefined,
		id: string,
		input: SaveInsightBoardRequest,
	): Promise<InsightBoard> {
		const viewer = await this.ctx.viewer(principal);
		const existing = await this.repo.board(id);
		if (!existing || !canSee(existing, viewer))
			throw new NotFoundException(codedRefusal('insights_board_gone', 'That board is no longer there'));
		const { home, ...rest } = input;
		const others = existing.homeFor.filter((person) => person !== viewer.userId);
		const homeFor = home ? [...others, viewer.userId] : others;
		// Anyone who sees a board may make it their home; only its maker changes what it holds.
		const content = canChange(existing, viewer)
			? rest
			: {
					...rest,
					name: existing.name,
					cards: existing.cards,
					dates: existing.dates,
					openTo: existing.openTo,
					roleIds: existing.roleIds,
				};
		const saved = await this.save(() =>
			this.repo.saveBoard(id, { ...content, homeFor }, { id: viewer.userId, name: viewer.name }, this.ctx.now()),
		);
		return this.boardFor(saved, viewer);
	}

	async deleteBoard(principal: AuthenticatedPrincipal | undefined, id: string): Promise<void> {
		const viewer = await this.ctx.viewer(principal);
		const existing = await this.repo.board(id);
		if (!existing)
			throw new NotFoundException(codedRefusal('insights_board_gone', 'That board is no longer there'));
		if (!canChange(existing, viewer)) throw notYours();
		await this.repo.deleteBoard(id);
	}
}
