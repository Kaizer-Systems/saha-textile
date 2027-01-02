import { BadRequestException, Inject, Injectable, Optional } from '@nestjs/common';
import {
	EMPTY_PAGE_SETTINGS,
	type AdminBuilderPage,
	type AdminLayoutView,
	type BringBackRequest,
	type CancelSwitchRequest,
	type GoLiveRequest,
	type GoLiveResponse,
	type GoLiveView,
	type LayoutExport,
	type LayoutHistoryResponse,
	LAYOUT_EXPORT_FORMAT,
	type PageSalesResponse,
	type PutBackRequest,
	type PageBuilderAlerts,
	type PageLayout,
	type PageSection,
	type PageTypeKey,
	type PendingGoLive,
	type ScheduleEntry,
} from '@saha-textile/contracts';
import {
	mayGoLivePage,
	budgetLines,
	budgetProblems,
	designNotes,
	layoutChanges,
	layoutLinks,
	layoutSummary,
	linkProblems,
	goneBlockProblems,
	handBackEntry,
	linkedBlockIds,
	liveEntry,
	livePeriods,
	onSchedule,
	pageSettingsGaps,
	pageSettingsProblems,
	pageTypeRules,
	previousLiveEntry,
	registeredPageTypes,
	sameSwitch,
	scheduleWithout,
	shopPath,
	shopPathTarget,
	showDayProblems,
	withLinkedBlocks,
	endMoment,
	type AdminUserRoleAssignmentRepository,
	type BlogPostRepository,
	type CategoryPlacementRepository,
	type LayoutProblem,
	type OrderRepository,
	type PageLayoutRepository,
	type ProductRepository,
	type RoleRepository,
	type SavedBlockRepository,
	type SiteSettingsRepository,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	BLOG_POST_REPOSITORY,
	CATEGORY_PLACEMENT_REPOSITORY,
	ORDER_REPOSITORY,
	PAGE_LAYOUT_REPOSITORY,
	PRODUCT_REPOSITORY,
	ROLE_REPOSITORY,
	SAVED_BLOCK_REPOSITORY,
	SITE_SETTINGS_REPOSITORY,
} from '../infra/tokens';
import { AccessService } from '../access/access.service';
import { codedRefusal } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { LanguageStore } from '../languages/language-store';
import { gone, notYours, putBackChanged } from './page-builder-refusals';
import { PageBuilderService, drawsBuilder } from './page-builder.service';

const WHOLE_PAGE = 'page';

/** The permission that changes what shoppers see (Q10 A): the owner and super admins. */
export const GO_LIVE_PERMISSION = 'page_builder.go_live';

const same = (a: readonly PageSection[], b: readonly PageSection[]): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * What holds a Go Live, one issue for each problem: its kind is the code, its section (or the language of the page's
 * own words) the path, and where in the section the values. The filter passes issues on and drops anything else.
 */
const goLiveRefusal = (problems: readonly LayoutProblem[]) => ({
	message: 'Validation failed',
	issues: problems.map((problem) => {
		const { kind, ...at } = problem;
		const params = Object.fromEntries(
			Object.entries(at).filter(
				(entry): entry is [string, string | number] =>
					typeof entry[1] === 'string' || typeof entry[1] === 'number',
			),
		);
		return {
			path: 'sectionId' in problem ? ['sections', problem.sectionId] : ['layout'],
			message: 'Something holds this layout’s Go Live',
			code: kind,
			params,
		};
	}),
});

/** Problems that only wait for time: a picture still being made (E5), or its word spots being measured (SG-1). */
const waits = (problem: LayoutProblem): boolean =>
	problem.kind === 'picture_not_ready' || problem.kind === 'words_unmeasured';

/**
 * Go Live (Page Builder build step 7): the checks with what will change and the speed budget (E1, E2, P6, SG-9,
 * SG-13, SG-16), going live now, at a time or by itself once pictures are ready (E5), History and Bring back (E3,
 * Q12), Put back and safe mode (SG-15), cancelling a switch, Ask for review (SG-18) and the bell's lines (SG-12).
 * Every page type goes through the same calls.
 */
@Injectable()
export class PageGoLiveService {
	constructor(
		@Inject(PAGE_LAYOUT_REPOSITORY) private readonly layouts: PageLayoutRepository,
		@Inject(SAVED_BLOCK_REPOSITORY) private readonly blocks: Pick<SavedBlockRepository, 'list'>,
		private readonly builder: PageBuilderService,
		private readonly languages: LanguageStore,
		@Inject(SITE_SETTINGS_REPOSITORY) private readonly settings: SiteSettingsRepository,
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findBySlug'>,
		@Inject(BLOG_POST_REPOSITORY) private readonly posts: Pick<BlogPostRepository, 'findBySlug'>,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive'>,
		@Optional()
		@Inject(CATEGORY_PLACEMENT_REPOSITORY)
		private readonly placements: Pick<CategoryPlacementRepository, 'listLivePaths'> | null = null,
		@Optional()
		@Inject(ORDER_REPOSITORY)
		private readonly orders: Pick<OrderRepository, 'paidTotalsBetween'> | null = null,
		// The one answer to "is this person an Administrator" (the role on an active account); without it, as in a
		// unit test built by hand, nobody is.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
		/** Not optional where the app wires it. The worker builds this by hand: a Go Live that waits was judged when asked. */
		@Inject(DateRulesService)
		private readonly dates: Pick<DateRulesService, 'checkRange' | 'limits'> | null = null,
	) {}

	// ── Checks ──────────────────────────────────────────────────────────────────────────────────────

	/** The sections that would go live: the draft with every linked block's current content (SG-5). */
	private async goingLive(sections: readonly PageSection[]): Promise<PageSection[]> {
		const ids = linkedBlockIds(sections);
		if (!ids.length) return [...sections];
		const blocks = new Map((await this.blocks.list()).map((block) => [block.id, block]));
		return withLinkedBlocks(sections, blocks);
	}

	/** Which of these shop paths open a live page now (SG-13). */
	private async livePaths(paths: readonly string[], now: Date): Promise<Set<string>> {
		const live = new Set<string>();
		let collections: Set<string> | null = null;
		for (const path of new Set(paths)) {
			const target = shopPathTarget(path);
			if (target.kind === 'fixed') live.add(path);
			else if (target.kind === 'product') {
				if (await this.products.findBySlug(target.slug, 'public').catch(() => null)) live.add(path);
			} else if (target.kind === 'collection') {
				collections ??= new Set(await (this.placements?.listLivePaths() ?? Promise.resolve([])));
				if (collections.has(target.path)) live.add(path);
			} else if (target.kind === 'blog_post') {
				const post = await this.posts.findBySlug(target.slug).catch(() => null);
				if (post?.status === 'live' && post.publishedAt && Date.parse(post.publishedAt) <= now.getTime()) {
					live.add(path);
				}
			}
		}
		return live;
	}

	/** Asked at Go Live and again when one waiting for its pictures goes: a block can be deleted in between. */
	private async goneBlocks(sections: readonly PageSection[]): Promise<LayoutProblem[]> {
		if (!linkedBlockIds(sections).length) return [];
		return goneBlockProblems(sections, new Set((await this.blocks.list()).map((block) => block.id)));
	}

	/** Everything that holds a revision's Go Live: the builder's list, links, gone blocks, the main heading, the budget. */
	async problems(pageType: PageTypeKey, sections: readonly PageSection[], now: Date): Promise<LayoutProblem[]> {
		const rules = pageTypeRules(pageType);
		if (!rules) return [];
		const locales = this.languages.shop();
		const links = layoutLinks(sections);
		const paths = links.flatMap((link) => {
			const path = shopPath(link.href, locales);
			return path === null ? [] : [path];
		});
		const live = await this.livePaths(paths, now);
		const page = await this.layouts.page(pageType, WHOLE_PAGE);
		const heading =
			rules.mainHeading === 'page_settings'
				? pageSettingsProblems(pageSettingsGaps(page?.settings ?? EMPTY_PAGE_SETTINGS, locales))
				: [];
		return [
			...(await this.builder.problemsFor(pageType, sections)),
			...(await this.goneBlocks(sections)),
			...linkProblems(links, locales, (path) => live.has(path)),
			...heading,
			...budgetProblems(budgetLines(sections, rules)),
		];
	}

	/**
	 * The days its sections and pictures show, judged as the layout goes live; one it was last live with stays. Asked at
	 * Go Live alone: a day that passes later is no fault of what shows, nor of one waiting for its pictures.
	 */
	private async showDays(layout: PageLayout, sections: readonly PageSection[], now: Date): Promise<LayoutProblem[]> {
		if (!this.dates) return [];
		// Nobody's rights move a plan's limits.
		const asked = { person: null, now };
		const [from, to, before] = await Promise.all([
			this.dates.limits('pageSection.from', asked),
			this.dates.limits('pageSection.until', asked),
			layout.lastLiveRevisionId ? this.layouts.revision(layout.lastLiveRevisionId) : null,
		]);
		return showDayProblems(sections, before?.sections ?? [], { from, to }, now);
	}

	/** SG-19: `page_builder.go_live` on every page, or this page type's own Go Live code. */
	private async canGoLive(permissions: readonly string[], pageType: string): Promise<boolean> {
		return mayGoLivePage(permissions, pageType);
	}

	/** Refuses a switch, a cancelled switch or a put-back on a page this admin may not go live on (SG-19). */
	async assertMayGoLive(permissions: readonly string[], type: string): Promise<void> {
		const pageType = this.requireType(type);
		if (!(await this.canGoLive(permissions, pageType))) throw notYours('page_go_live_not_allowed');
	}

	/** E1, E2, P6: what Go Live would do, and what holds it. */
	async view(id: string, permissions: readonly string[], now = new Date()): Promise<GoLiveView> {
		const layout = await this.requireLayout(id);
		const rules = pageTypeRules(layout.pageType);
		if (!rules) throw gone('page_unknown');
		const draft = layout.draftRevisionId ? await this.layouts.revision(layout.draftRevisionId) : null;
		const sections = await this.goingLive(draft?.sections ?? []);
		const [page, siblings, problems] = await Promise.all([
			this.layouts.page(layout.pageType, WHOLE_PAGE),
			this.layouts.layouts(layout.pageType, WHOLE_PAGE),
			this.problems(layout.pageType, sections, now),
		]);
		problems.push(...(await this.showDays(layout, sections, now)));
		const schedule = page?.schedule ?? [];
		const live = (await this.builderOn(layout.pageType, page, now)) ? liveEntry(schedule, now) : null;
		const liveRevision = live ? await this.layouts.revision(live.revisionId) : null;
		const names = new Map(siblings.map((sibling) => [sibling.id, sibling.name]));
		return {
			layoutId: layout.id,
			layoutName: layout.name,
			draftRevisionId: draft?.id ?? null,
			problems: problems.filter((problem) => !waits(problem)),
			waitingPictures: problems.filter(waits).length,
			liveLayoutName: live ? (names.get(live.layoutId) ?? null) : null,
			changes: layoutChanges(liveRevision?.sections ?? null, sections),
			budget: budgetLines(sections, rules),
			summary: layoutSummary(sections),
			notes: designNotes(sections),
			linkedBlocks: await this.linkedBlocks(sections, siblings),
			handBackTo: siblings
				.filter((sibling) => sibling.id !== layout.id && sibling.lastLiveRevisionId)
				.map((sibling) => ({ layoutId: sibling.id, name: sibling.name })),
			naturalHandBack: live && live.layoutId !== layout.id ? live.layoutId : null,
			canGoLive: await this.canGoLive(permissions, layout.pageType),
		};
	}

	/** Linked blocks the draft uses, and the other layouts whose drafts link them too (C43). */
	private async linkedBlocks(sections: readonly PageSection[], siblings: readonly PageLayout[]) {
		const ids = linkedBlockIds(sections);
		if (!ids.length) return [];
		const blocks = new Map((await this.blocks.list()).map((block) => [block.id, block]));
		const drafts = await Promise.all(
			siblings.map(async (sibling) => ({
				name: sibling.name,
				ids: linkedBlockIds((await this.layouts.revision(sibling.draftRevisionId ?? ''))?.sections ?? []),
			})),
		);
		return ids.flatMap((blockId) => {
			const block = blocks.get(blockId);
			return block
				? [
						{
							blockId,
							name: block.name,
							layouts: drafts.filter((draft) => draft.ids.includes(blockId)).map((draft) => draft.name),
						},
					]
				: [];
		});
	}

	private async builderOn(
		pageType: PageTypeKey,
		page: { safeMode: unknown; schedule: ScheduleEntry[] } | null,
		now: Date,
	): Promise<boolean> {
		const switches = await this.settings.get('storefront.pageBuilder');
		return drawsBuilder(switches?.[pageType], liveEntry(page?.schedule ?? [], now), page?.safeMode ?? null);
	}

	// ── Go Live ─────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Go Live now, at a time, or by itself once its pictures are ready (E5). The draft checked is the draft that goes:
	 * a newer one is refused (409). Linked blocks are drawn into a revision of their own first, so what went live is
	 * kept exactly. That revision, the schedule entry, the revision's mark, the layout's pointer, the review asked for,
	 * the line in the edit log and the request to ask the shop for the page (FX-8) are one step; the same switch pressed
	 * again adds nothing.
	 */
	async goLive(
		actor: string | null,
		id: string,
		request: GoLiveRequest,
		permissions: readonly string[],
		now = new Date(),
	): Promise<GoLiveResponse> {
		const layout = await this.requireLayout(id);
		if (!(await this.canGoLive(permissions, layout.pageType))) throw notYours('page_go_live_not_allowed');
		if (!layout.draftRevisionId || layout.draftRevisionId !== request.expectedDraftId) {
			throw await this.builder.movedOn(layout);
		}
		const draft = await this.layouts.revision(layout.draftRevisionId);
		if (!draft) throw gone('layout_draft_missing');
		const sections = await this.goingLive(draft.sections);
		const problems = [
			...(await this.problems(layout.pageType, sections, now)),
			...(await this.showDays(layout, sections, now)),
		];
		const blocking = problems.filter((problem) => !(request.whenReady && waits(problem)));
		if (blocking.length) {
			throw new BadRequestException(goLiveRefusal(blocking));
		}
		await this.dates?.checkRange(
			{ from: 'pageSwitch.from', to: 'pageSwitch.until' },
			{ from: request.from, to: request.until },
			{ person: null, now },
		);
		const waiting = problems.some(waits);
		const from =
			// "Now" picked a little while ago starts now: at its own moment, a switch made since then would win over it.
			request.from && Date.parse(request.from) > now.getTime() ? request.from : now.toISOString();
		const live = Date.parse(from) <= now.getTime();
		const { older, warms } = await this.builder.inOneStep(async (context) => {
			const current = await this.requireLayout(id);
			const handBack = await this.handBack(current, request);
			// What was checked is what goes, so a draft saved meanwhile is refused. Linked blocks drawn in: that content
			// is a revision of its own, and it is what goes live.
			let going: { id: string } | null = current.draftRevisionId === draft.id ? draft : null;
			if (going && !same(sections, draft.sections))
				going = await this.layouts.saveDraft({
					layoutId: id,
					sections,
					expectedDraftId: draft.id,
					by: actor,
					at: now.toISOString(),
				});
			if (!going) return { older: current, warms: [] };
			const entry: ScheduleEntry = { revisionId: going.id, layoutId: id, from, until: request.until, by: actor };
			if (waiting) {
				await this.wait(layout.pageType, { entry, handBack, requestedAt: now.toISOString() }, now, context);
				return { older: null, warms: [] };
			}
			await this.switchTo(layout.pageType, entry, handBack, now, {}, context);
			return { older: null, warms: await this.builder.keepWarms(layout.pageType, now, live, context) };
		});
		if (older) throw await this.builder.movedOn(older);
		if (waiting) return { state: 'waiting', page: await this.builder.page(layout.pageType, now) };
		await this.builder.sendWarms(warms);
		return { state: live ? 'live' : 'scheduled', page: await this.builder.page(layout.pageType, now) };
	}

	/** The Go Lives of a page that wait for pictures, and its schedule: read in the running step where there is one. */
	private async waitingOn(pageType: PageTypeKey): Promise<PendingGoLive[]> {
		return (await this.layouts.page(pageType, WHOLE_PAGE))?.pending ?? [];
	}

	private async scheduleOf(pageType: PageTypeKey): Promise<ScheduleEntry[]> {
		return (await this.layouts.page(pageType, WHOLE_PAGE))?.schedule ?? [];
	}

	/**
	 * The schedule as the step reads it, and the moment the step judges it by: `now`, or the page's last save when that is
	 * later. Of two presses at one moment the one with the earlier clock can come second, here or from another server; by
	 * its own clock the switch the first one made would still lie ahead, and it would be made again.
	 */
	private async scheduleNow(pageType: PageTypeKey, now: Date): Promise<{ schedule: ScheduleEntry[]; moment: Date }> {
		const page = await this.layouts.page(pageType, WHOLE_PAGE);
		const moment = page ? new Date(Math.max(now.getTime(), Date.parse(page.updatedAt))) : now;
		return { schedule: page?.schedule ?? [], moment };
	}

	/** E5: this Go Live joins the page's waiting ones, read in the step, so that one asked for beside it stays. */
	private async wait(
		pageType: PageTypeKey,
		waiting: PendingGoLive,
		now: Date,
		context?: TransactionContext,
	): Promise<void> {
		const { entry } = waiting;
		const pending = await this.waitingOn(pageType);
		const back = (row: PendingGoLive) => row.handBack?.revisionId;
		if (pending.some((row) => sameSwitch(row.entry, entry, now) && back(row) === back(waiting))) return;
		await this.layouts.setPending(pageType, WHOLE_PAGE, [...pending, waiting], now.toISOString());
		await this.builder.record(
			entry.by,
			'page_layout.go_live_waiting',
			entry.layoutId,
			{ from: entry.from, until: entry.until },
			context,
		);
	}

	/**
	 * The schedule gains the switch and its hand-back, the review asked for is answered, and the line is written: in the
	 * caller's step. The page is drawn by the builder from the moment this switch starts (drawsBuilder).
	 */
	private async switchTo(
		pageType: PageTypeKey,
		entry: ScheduleEntry,
		handBack: { revisionId: string; layoutId: string } | null,
		now: Date,
		how: { byItself?: true },
		context?: TransactionContext,
	): Promise<void> {
		const back = handBackEntry(entry, handBack);
		const also = back ? [back] : [];
		const { schedule, moment } = await this.scheduleNow(pageType, now);
		if ([entry, ...also].every((row) => onSchedule(schedule, row, moment))) return;
		await this.layouts.goLive({ pageType, target: WHOLE_PAGE, entry, also, at: now.toISOString() });
		await this.layouts.setReviewRequest(entry.layoutId, null);
		await this.builder.record(
			entry.by,
			'page_layout.go_live',
			entry.layoutId,
			{
				revisionId: entry.revisionId,
				from: entry.from,
				until: entry.until,
				handBackTo: handBack?.layoutId ?? null,
				...how,
			},
			context,
		);
	}

	/** E2 "then back to": the chosen layout's last live revision, from the end of this switch. */
	private async handBack(
		layout: PageLayout,
		request: GoLiveRequest,
	): Promise<{ revisionId: string; layoutId: string } | null> {
		if (!request.until || !request.handBackTo) return null;
		const other = await this.layouts.layout(request.handBackTo);
		if (!other || other.pageType !== layout.pageType || !other.lastLiveRevisionId || other.id === layout.id) {
			throw new BadRequestException(
				codedRefusal('hand_back_refused', 'That layout cannot take over', 'handBackTo'),
			);
		}
		return { revisionId: other.lastLiveRevisionId, layoutId: other.id };
	}

	/**
	 * E5: Go Lives waiting for pictures. Each is checked again; it joins the schedule once nothing holds it (a start
	 * already past becomes now), stays while a picture isn't ready, one that failed or is gone included (its row on the
	 * page can be taken off), and is dropped (and audited) if something else now holds it, such as a link whose page went
	 * off the shop. Run by the worker every minute; answers how many went.
	 *
	 * Each is a step of its own: it leaves the waiting ones and joins the schedule, with its line, or stays as it was for
	 * the next minute.
	 */
	async settleWaiting(now = new Date()): Promise<number> {
		let went = 0;
		for (const rules of registeredPageTypes()) {
			const pageType = rules.key as PageTypeKey;
			for (const row of await this.waitingOn(pageType)) {
				const revision = await this.layouts.revision(row.entry.revisionId);
				const problems = revision ? await this.problems(pageType, revision.sections, now) : [];
				const held = !revision || problems.some((problem) => !waits(problem));
				if (!held && problems.length) continue;
				const from = Date.parse(row.entry.from) < now.getTime() ? now.toISOString() : row.entry.from;
				const ended = !held && !!row.entry.until && endMoment(row.entry.until) <= new Date(from);
				const live = Date.parse(from) <= now.getTime();
				const warms = await this.builder.inOneStep(async (context) => {
					if (!(await this.takeOffWaiting(pageType, row, now))) return null;
					if (held || ended) {
						await this.builder.record(
							null,
							'page_layout.go_live_dropped',
							row.entry.layoutId,
							ended ? { ended: true } : { problems: problems.length },
							context,
						);
						return null;
					}
					await this.switchTo(
						pageType,
						{ ...row.entry, from },
						row.handBack,
						now,
						{ byItself: true },
						context,
					);
					return this.builder.keepWarms(pageType, now, live, context);
				});
				if (!warms) continue;
				await this.builder.sendWarms(warms);
				went += 1;
			}
		}
		return went;
	}

	/**
	 * One waiting Go Live leaves the page's list, in the step that also saves what becomes of it. The list is read in that
	 * step: one asked for meanwhile stays on it, and one cancelled or settled meanwhile is left alone (false).
	 */
	private async takeOffWaiting(
		pageType: PageTypeKey,
		{ entry, requestedAt }: PendingGoLive,
		now: Date,
	): Promise<boolean> {
		const pending = await this.waitingOn(pageType);
		const keep = pending.filter(
			(row) =>
				row.requestedAt !== requestedAt ||
				row.entry.revisionId !== entry.revisionId ||
				row.entry.from !== entry.from,
		);
		if (keep.length === pending.length) return false;
		await this.layouts.setPending(pageType, WHOLE_PAGE, keep, now.toISOString());
		return true;
	}

	/** Takes a waiting Go Live off (E5 "Wait" after all). */
	async cancelWaiting(
		actor: string | null,
		type: string,
		layoutId: string,
		now = new Date(),
	): Promise<AdminBuilderPage> {
		const pageType = this.requireType(type);
		await this.builder.inOneStep(async (context) => {
			const pending = await this.waitingOn(pageType);
			const keep = pending.filter((row) => row.entry.layoutId !== layoutId);
			if (keep.length === pending.length) throw gone('go_live_not_waiting');
			await this.layouts.setPending(pageType, WHOLE_PAGE, keep, now.toISOString());
			await this.builder.record(actor, 'page_layout.go_live_cancelled', layoutId, {}, context);
		});
		return this.builder.page(pageType, now);
	}

	// ── The schedule: cancel, put back, safe mode ──────────────────────────────────────────────────

	/** A1: takes a switch still to come off the schedule. */
	async cancelSwitch(
		actor: string | null,
		type: string,
		request: CancelSwitchRequest,
		now = new Date(),
	): Promise<AdminBuilderPage> {
		const pageType = this.requireType(type);
		await this.builder.inOneStep(async (context) => {
			const next = scheduleWithout(await this.scheduleOf(pageType), request, now);
			if (!next) throw gone('switch_not_found');
			await this.layouts.setSchedule(pageType, WHOLE_PAGE, next, now.toISOString());
			await this.builder.record(
				actor,
				'page_layout.cancel_switch',
				request.revisionId,
				{ from: request.from },
				context,
			);
		});
		return this.builder.page(pageType, now);
	}

	/**
	 * SG-15: one click brings back the layout that showed before the one showing now. The page names the one it offered:
	 * pressed again, that one shows already and nothing changes, and a switch made meanwhile is never undone by it.
	 */
	async putBack(
		actor: string | null,
		type: string,
		{ revisionId: offered }: PutBackRequest = { revisionId: null },
		now = new Date(),
	): Promise<AdminBuilderPage> {
		const pageType = this.requireType(type);
		const { shownAt, warms } = await this.builder.inOneStep(async (context) => {
			const { schedule, moment } = await this.scheduleNow(pageType, now);
			const showing = liveEntry(schedule, moment);
			if (offered && showing?.revisionId === offered) return { shownAt: moment, warms: [] };
			const previous = previousLiveEntry(schedule, showing);
			if (!previous) throw gone('nothing_to_put_back');
			if (offered && previous.revisionId !== offered) throw putBackChanged();
			const { revisionId, layoutId } = previous;
			const at = moment.toISOString();
			const entry: ScheduleEntry = { revisionId, layoutId, from: at, until: null, by: actor };
			await this.layouts.goLive({ pageType, target: WHOLE_PAGE, entry, at });
			await this.builder.record(actor, 'page_layout.put_back', layoutId, { revisionId }, context);
			return { shownAt: moment, warms: await this.builder.keepWarms(pageType, moment, true, context) };
		});
		await this.builder.sendWarms(warms);
		return this.builder.page(pageType, shownAt);
	}

	/** A super admin holds the system Administrator role. */
	private async isSuperAdmin(userId: string | null): Promise<boolean> {
		return this.access ? this.access.isAdministrator(userId) : false;
	}

	/** SG-15: super admins put a page on the shop's fixed code (and take it off again); Go Live never undoes it. */
	async safeMode(actor: string | null, type: string, on: boolean, now = new Date()): Promise<AdminBuilderPage> {
		const pageType = this.requireType(type);
		if (!(await this.isSuperAdmin(actor))) throw notYours('safe_mode_super_admin_only');
		await this.builder.inOneStep(async (context) => {
			await this.layouts.setSafeMode(
				pageType,
				WHOLE_PAGE,
				on ? { by: actor, at: now.toISOString() } : null,
				now.toISOString(),
			);
			const action = on ? 'page_builder.safe_mode_on' : 'page_builder.safe_mode_off';
			await this.builder.record(actor, action, pageType, {}, context);
		});
		return this.builder.page(pageType, now);
	}

	// ── History (E3, Q12) ───────────────────────────────────────────────────────────────────────────

	async history(id: string, now = new Date()): Promise<LayoutHistoryResponse> {
		const layout = await this.requireLayout(id);
		const page = await this.layouts.page(layout.pageType, WHOLE_PAGE);
		const showing = (await this.builderOn(layout.pageType, page, now))
			? liveEntry(page?.schedule ?? [], now)
			: null;
		const revisions = await this.layouts.revisions(id, 60);
		return {
			revisions: await Promise.all(
				revisions.map(async (revision) => ({
					id: revision.id,
					number: revision.number,
					createdAt: revision.createdAt,
					createdByName: await this.builder.adminName(revision.createdBy),
					wentLiveAt: revision.wentLiveAt,
					sections: revision.sections.filter((section) => !section.hidden).length,
					isDraft: revision.id === layout.draftRevisionId,
					isLive: showing?.revisionId === revision.id,
				})),
			),
		};
	}

	/** E3 "Bring back": a saved revision's sections become the draft (a new revision; nothing is overwritten). */
	async bringBack(
		actor: string | null,
		id: string,
		request: BringBackRequest,
		now = new Date(),
	): Promise<AdminLayoutView> {
		const revision = await this.layouts.revision(request.revisionId);
		if (!revision || revision.layoutId !== id) throw gone('layout_revision_not_found');
		return this.builder.saveDraft(
			actor,
			id,
			{ sections: revision.sections, expectedDraftId: request.expectedDraftId },
			now,
			[['page_layout.bring_back', { from: revision.number }]],
		);
	}

	// ── Export and import (SG-22), sales by schedule (SG-23) ───────────────────────────────────────────

	/** The draft (or, without one, the last live revision) as a file another environment can import. */
	async export(id: string, now = new Date()): Promise<LayoutExport> {
		const layout = await this.requireLayout(id);
		const revision = await this.layouts.revision(layout.draftRevisionId ?? layout.lastLiveRevisionId ?? '');
		return {
			format: LAYOUT_EXPORT_FORMAT,
			version: 1,
			pageType: layout.pageType,
			name: layout.name,
			sections: revision?.sections ?? [],
			exportedAt: now.toISOString(),
		};
	}

	/**
	 * A layout from another environment becomes a new layout of this page with that draft. Its sections passed the
	 * same schema on the way in; a picture this environment lacks shows in its Go Live checks.
	 */
	async import(actor: string | null, type: string, file: LayoutExport, now = new Date()): Promise<AdminLayoutView> {
		const pageType = this.requireType(type);
		if (file.pageType !== pageType) {
			throw new BadRequestException(
				codedRefusal('import_other_page', 'That file is for another page', 'pageType'),
			);
		}
		return this.builder.importLayout(actor, pageType, file, now);
	}

	/** SG-23: paid orders while each layout showed, from our own orders; no tracking on the shop. */
	async sales(type: string, now = new Date()): Promise<PageSalesResponse> {
		const pageType = this.requireType(type);
		const [page, layouts] = await Promise.all([
			this.layouts.page(pageType, WHOLE_PAGE),
			this.layouts.layouts(pageType, WHOLE_PAGE),
		]);
		const names = new Map(layouts.map((layout) => [layout.id, layout.name]));
		const periods = livePeriods(page?.schedule ?? [], now);
		return {
			rows: await Promise.all(
				periods.map(async (period) => {
					const totals = this.orders
						? await this.orders.paidTotalsBetween(period.from, period.until ?? now.toISOString())
						: { orders: 0, totalINR: 0 };
					return {
						layoutId: period.entry.layoutId,
						layoutName: names.get(period.entry.layoutId) ?? period.entry.layoutId,
						from: period.from,
						until: period.until,
						...totals,
					};
				}),
			),
		};
	}

	// ── Ask for review (SG-18) and the bell (SG-12) ─────────────────────────────────────────────────

	async askReview(actor: string | null, id: string, note: string, now = new Date()): Promise<void> {
		await this.builder.inOneStep(async (context) => {
			await this.requireLayout(id);
			await this.layouts.setReviewRequest(id, { by: actor, at: now.toISOString(), note });
			await this.builder.record(actor, 'page_layout.ask_review', id, { note: note.length > 0 }, context);
		});
	}

	/** A reviewer clears a request without going live (the draft needs more work). */
	async closeReview(actor: string | null, id: string, permissions: readonly string[]): Promise<void> {
		const layout = await this.requireLayout(id);
		if (!(await this.canGoLive(permissions, layout.pageType))) throw notYours('page_review_not_yours');
		await this.builder.inOneStep(async (context) => {
			await this.layouts.setReviewRequest(id, null);
			await this.builder.record(actor, 'page_layout.review_closed', id, {}, context);
		});
	}

	/**
	 * Brief 26 N2: the Go Lives waiting for pictures on the pages these permissions may go live on, for the worklist,
	 * or the ones a person asked for (`by`), for their "Asked by me".
	 */
	async waiting(
		permissions: readonly string[],
		by: string | null = null,
	): Promise<{ layoutId: string; layoutName: string; pageType: string; by: string | null; at: string }[]> {
		const rows: { layoutId: string; layoutName: string; pageType: string; by: string | null; at: string }[] = [];
		for (const rules of registeredPageTypes()) {
			const pageType = rules.key as PageTypeKey;
			if (!by && !mayGoLivePage(permissions, pageType)) continue;
			const page = await this.layouts.page(pageType, WHOLE_PAGE);
			for (const pending of page?.pending ?? []) {
				if (by && pending.entry.by !== by) continue;
				const layout = await this.layouts.layout(pending.entry.layoutId);
				rows.push({
					layoutId: pending.entry.layoutId,
					layoutName: layout?.name ?? pending.entry.layoutId,
					pageType,
					by: pending.entry.by,
					at: pending.requestedAt,
				});
			}
		}
		return rows;
	}

	/** Brief 26 N2: the reviews a person asked for and nobody has answered yet. */
	async reviewsAskedBy(
		userId: string,
	): Promise<{ layoutId: string; layoutName: string; pageType: string; at: string }[]> {
		return (await this.layouts.reviewRequests())
			.filter(
				(layout): layout is PageLayout & { reviewRequest: NonNullable<PageLayout['reviewRequest']> } =>
					layout.reviewRequest?.by === userId,
			)
			.map((layout) => ({
				layoutId: layout.id,
				layoutName: layout.name,
				pageType: layout.pageType,
				at: layout.reviewRequest.at,
			}));
	}

	async alerts(permissions: readonly string[]): Promise<PageBuilderAlerts> {
		// Each reviewer sees the requests on the pages they may go live on (SG-19).
		const requests = (await this.layouts.reviewRequests()).filter((layout) =>
			mayGoLivePage(permissions, layout.pageType),
		);
		const nightly = await this.settings.get('page_builder_nightly_check');
		return {
			reviews: await Promise.all(
				requests.map(async (layout) => ({
					layoutId: layout.id,
					pageType: layout.pageType,
					layoutName: layout.name,
					byName: await this.builder.adminName(layout.reviewRequest?.by ?? null),
					at: layout.reviewRequest?.at ?? layout.updatedAt,
					note: layout.reviewRequest?.note ?? '',
				})),
			),
			nightly: nightly
				? {
						checkedAt: nightly.checkedAt,
						layouts: nightly.layouts
							.filter((row) => row.problems > 0)
							.map((row) => ({ ...row, pageType: row.pageType as PageTypeKey })),
					}
				: null,
		};
	}

	/**
	 * SG-12: every night, each live and scheduled revision runs through the Go Live checks again (a link whose page
	 * went off the shop, a picture gone, a language added). The result is kept for the bell.
	 */
	async nightlyCheck(now = new Date()): Promise<number> {
		const rows: Array<{ layoutId: string; pageType: string; layoutName: string; problems: number }> = [];
		for (const rules of registeredPageTypes()) {
			const pageType = rules.key as PageTypeKey;
			const page = await this.layouts.page(pageType, WHOLE_PAGE);
			const schedule = page?.schedule ?? [];
			const live = liveEntry(schedule, now);
			const wanted = schedule.filter((entry) => entry === live || Date.parse(entry.from) > now.getTime());
			const seen = new Set<string>();
			for (const entry of wanted) {
				if (seen.has(entry.revisionId)) continue;
				seen.add(entry.revisionId);
				const [revision, layout] = await Promise.all([
					this.layouts.revision(entry.revisionId),
					this.layouts.layout(entry.layoutId),
				]);
				const problems = revision ? await this.problems(pageType, revision.sections, now) : [];
				rows.push({
					layoutId: entry.layoutId,
					pageType,
					layoutName: layout?.name ?? entry.layoutId,
					// Measurements still on their way are not something to fix.
					problems: revision ? problems.filter((problem) => !waits(problem)).length : 1,
				});
			}
		}
		await this.settings.set('page_builder_nightly_check', { checkedAt: now.toISOString(), layouts: rows });
		return rows.filter((row) => row.problems > 0).length;
	}

	private requireType(type: string): PageTypeKey {
		if (!pageTypeRules(type)) throw gone('page_unknown');
		return type as PageTypeKey;
	}

	private async requireLayout(id: string): Promise<PageLayout> {
		const layout = id ? await this.layouts.layout(id) : null;
		if (!layout) throw gone('layout_not_found');
		return layout;
	}
}
