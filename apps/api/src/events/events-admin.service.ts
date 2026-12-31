import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	type AdminShopEventListQuery,
	type AdminShopEventListResponse,
	type AuditLog,
	ShopEvent,
	type ShopEventCreate,
	type ShopEventProblem,
	type ShopEventPreviewLink,
	type ShopEventPublishResult,
	type ShopEventReview,
	type ShopEventUpdate,
	type ShopEventWrite,
} from '@saha-textile/contracts';
import {
	endMoment,
	sanitizeArticleHtml,
	shopEventPublishProblems,
	shopEventSaveProblems,
	shopEventTimeProblem,
	type AuditLogRepository,
	type ProductTagRepository,
	type ShopEventRepository,
	type TransactionContext,
	type TransactionManagerPort,
	eventCategories,
} from '@saha-textile/core-domain';

import { HOLDING_NOTHING, newlyNamed, PickedCategories } from '../catalog/picked-categories';
import { codedRefusal } from '../common/coded-refusal';
import { DateRulesService } from '../date-rules/date-rules.service';
import { LanguageStore } from '../languages/language-store';
import {
	AUDIT_LOG_REPOSITORY,
	LANGUAGE_COVERAGE_REPOSITORY,
	PRODUCT_TAG_REPOSITORY,
	SHOP_EVENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { EventCatalog } from './event-catalog';
import { EventClock } from './event-clock';
import { EventMessenger } from './event-messenger';
import type { LanguageCoverageRepository } from '@saha-textile/core-domain';
import { missingFilter } from '../languages/missing-filter';
import { addingOnce } from '../common/once/adding-once';

/** How long an admin's popup preview link works. */
const PREVIEW_MINUTES = 30;

/** Trimmed text per language, empty languages dropped. */
const clean = (values: Readonly<Record<string, string>>): Record<string, string> =>
	Object.fromEntries(
		Object.entries(values)
			.map(([locale, value]) => [locale, value.trim()] as const)
			.filter(([, value]) => value.length > 0),
	);

/** Problems travel as field issues, the one part of an error body the API filter passes on. */
/** Only the event's own popup pictures keep a stored version (R4-1; media step 4d). The schema defaults them to {}. */
const ownVersions = (body: {
	popupAssetIds: readonly string[];
	imageVersions: Readonly<Record<string, string>>;
}): Record<string, string> =>
	Object.fromEntries(Object.entries(body.imageVersions).filter(([assetId]) => body.popupAssetIds.includes(assetId)));

const refusal = (problems: readonly ShopEventProblem[]): BadRequestException =>
	new BadRequestException({
		message: 'event_refused',
		issues: problems.map((problem) => ({
			path: [problem.code, problem.target],
			message: problem.detail || problem.code,
			code: problem.code,
		})),
	});

/** An event changed since the copy this save, or this Publish, was made from. */
const stale = (): ConflictException =>
	new ConflictException(codedRefusal('stale_revision', 'Someone else changed this event first', 'revision'));

type EventTimes = Pick<ShopEvent, 'startsAt' | 'endsAt'>;

/** An event's own times, by their names in the date rules. A launch has only the first. */
const TIMES = { from: 'saleEvent.startsAt', to: 'saleEvent.endsAt' } as const;

/** How many times Publish checks an event again that was edited while it was being checked. */
const PUBLISH_CHECKS = 3;

/**
 * The admin side of launch and sale events: drafts, Review, Publish, and the changes allowed
 * once an event is published. Every write is audited, and changes only its own fields of the event as it stands.
 */
@Injectable()
export class EventsAdminService {
	constructor(
		@Inject(SHOP_EVENT_REPOSITORY) private readonly events: ShopEventRepository,
		private readonly languages: LanguageStore,
		private readonly catalog: EventCatalog,
		private readonly clock: EventClock,
		private readonly messenger: EventMessenger,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'checkRange' | 'problem'>,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional()
		@Inject(LANGUAGE_COVERAGE_REPOSITORY)
		private readonly coverage: LanguageCoverageRepository | null = null,
		/** Not optional where the app wires them. */
		@Inject(PRODUCT_TAG_REPOSITORY) private readonly tags: Pick<ProductTagRepository, 'hold'> | null = null,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
		@Inject(PickedCategories) private readonly picked: Pick<PickedCategories, 'holding'> = HOLDING_NOTHING,
	) {}

	async list(query: AdminShopEventListQuery): Promise<AdminShopEventListResponse> {
		const { missing, ids, ...filter } = query;
		return this.events.list({ ...filter, ...(await missingFilter(this.coverage, 'events', missing, ids)) });
	}

	async detail(id: string): Promise<ShopEvent> {
		const event = await this.events.findById(id);
		if (!event) throw new NotFoundException(codedRefusal('event_not_found', 'Event not found', 'event'));
		return event;
	}

	/** A change of an event and its line in the edit log are one step: neither is ever there without the other. */
	private step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	/**
	 * Writes an event and its line in the edit log in one transaction, holding each tag it names and each category it
	 * comes to name: one deleted at this moment either is found gone here, and the save is refused, or finds this event
	 * using it, and the delete is refused.
	 */
	private async holdingPicks<T>(
		next: ShopEvent,
		stored: ShopEvent | null,
		write: (context?: TransactionContext) => Promise<T>,
	): Promise<T> {
		const { type, sale, launch } = next;
		const tagIds = type === 'sale' ? sale.tags.map((line) => line.tagId) : launch.tagIds;
		const categoryIds = newlyNamed(stored ? eventCategories(stored) : [], eventCategories(next));
		const unknown = (ids: readonly string[]) =>
			refusal(ids.map((target) => ({ code: 'unknown_item', target, locale: null, gaps: [], detail: '' })));
		const { tags, transactions } = this;
		if (!transactions) return write();
		return transactions.withTransaction(async (context) => {
			const held = new Set((await tags?.hold(tagIds)) ?? tagIds);
			const gone = tagIds.filter((id) => !held.has(id));
			if (gone.length) throw unknown(gone);
			return this.picked.holding(categoryIds, unknown, () => write(context));
		});
	}

	private fields(body: ShopEventWrite) {
		return {
			name: body.name.trim(),
			title: clean(body.title),
			// The rich editor's markup, cut down to the blog's allowlist like an article.
			message: Object.fromEntries(
				Object.entries(clean(body.message))
					.map(([locale, html]) => [locale, sanitizeArticleHtml(html)] as const)
					.filter(([, html]) => html.length > 0),
			),
			startsAt: body.startsAt,
			endsAt: body.endsAt,
			linkHref: body.linkHref,
			showCountdown: body.showCountdown,
			showPopup: body.showPopup,
			popupAssetIds: body.popupAssetIds,
			imageVersions: ownVersions(body),
			popupImageSide: body.popupImageSide,
			nowLiveDays: body.nowLiveDays,
			launch: body.launch,
			sale: body.sale,
		};
	}

	async create(body: ShopEventCreate, actor: string | null): Promise<ShopEvent> {
		const problems = shopEventSaveProblems(body.type, body);
		if (problems.length) throw refusal(problems);
		const event = ShopEvent.parse({
			id: `evt_${randomUUID()}`,
			type: body.type,
			status: 'draft',
			...this.fields(body),
			...(body.type === 'launch' ? { endsAt: null } : { launch: undefined }),
		});
		const add = async (context?: TransactionContext) => {
			const saved = await this.events.create(event);
			await this.record(actor, `event.${saved.type}.create`, saved.id, { name: saved.name }, context);
			return saved;
		};
		return addingOnce(
			this.transactions,
			'shopEvent',
			() => this.holdingPicks(event, null, add),
			({ id, name }) => ({ id, number: name }),
		);
	}

	/**
	 * Draft and scheduled events change freely; a scheduled one must still pass Publish's checks.
	 * A running sale may move its end, change its rules and hold products back. A launch that
	 * has started, an ended sale and a cancelled event are read-only. A form opened before someone
	 * else's change, or before the clock's, is refused: its older copy would undo that change.
	 *
	 * Its times (date rules, Q16): a draft holds any, since Publish judges them. On a published event a changed start is
	 * from now on and a changed end after now, both within the planning horizon; one that isn't changed stays, whatever
	 * the horizon says by then.
	 */
	async update(id: string, body: ShopEventUpdate, actor: string | null): Promise<ShopEvent> {
		const current = await this.detail(id);
		const problems = shopEventSaveProblems(current.type, body);
		if (problems.length) throw refusal(problems);
		if (current.revision !== body.revision) throw stale();
		let patch: Partial<ShopEvent>;
		if (current.status === 'draft' || current.status === 'scheduled') {
			patch = { ...this.fields(body), ...(current.type === 'launch' ? { endsAt: null } : {}) };
			const next = ShopEvent.parse({ ...current, ...patch });
			if (current.status === 'scheduled') {
				await this.checkTimes(current, next);
				const blocking = (await this.publishProblems({ ...next, status: 'draft' }, current)).filter(
					(problem) => problem.code !== 'not_draft',
				);
				if (blocking.length) throw refusal(blocking);
			}
		} else if (current.status === 'live' && current.type === 'sale') {
			await this.checkTimes(current, { startsAt: current.startsAt, endsAt: body.endsAt });
			if (!body.endsAt || endMoment(body.endsAt) <= new Date()) {
				throw refusal([{ code: 'end_before_start', target: 'endsAt', locale: null, gaps: [], detail: '' }]);
			}
			patch = {
				endsAt: body.endsAt,
				sale: body.sale,
				showCountdown: body.showCountdown,
				showPopup: body.showPopup,
				popupAssetIds: body.popupAssetIds,
				imageVersions: ownVersions(body),
				popupImageSide: body.popupImageSide,
			};
		} else {
			throw new BadRequestException(
				codedRefusal('event_is_over', 'This event can no longer be changed', 'event'),
			);
		}
		// A running sale's prices change with it: the products it had, and those it has now, are asked for in search.
		const reached = current.status === 'live' ? await this.clock.reached(current, { ...current, ...patch }) : [];
		const saved = await this.holdingPicks({ ...current, ...patch }, current, async (context) => {
			const written = await this.events.transition(id, current.status, patch, body.revision);
			if (!written) throw stale();
			await this.clock.askForSearch(reached);
			await this.record(actor, `event.${written.type}.save`, written.id, { status: written.status }, context);
			return written;
		});
		if (saved.status !== 'draft') await this.clock.poke();
		if (current.status === 'live') await this.clock.reindexSale(id, reached);
		return saved;
	}

	/** Drafts only. A published event is cancelled instead, so its record stays. */
	async remove(id: string, actor: string | null): Promise<void> {
		const event = await this.detail(id);
		await this.step(async (context) => {
			if (event.status !== 'draft' || !(await this.events.remove(id)))
				throw new BadRequestException(
					codedRefusal('event_not_a_draft', 'Only a draft can be deleted; cancel it instead', 'event'),
				);
			await this.record(actor, `event.${event.type}.delete`, id, { name: event.name }, context);
		});
	}

	/** Refuses a changed time of a published event in the calendar's words, with the days that work. */
	private async checkTimes(saved: EventTimes, next: EventTimes): Promise<void> {
		await this.dates.checkRange(
			TIMES,
			{ from: next.startsAt, to: next.endsAt },
			// Nobody's rights move a plan's limits.
			{ person: null, saved: { from: saved.startsAt, to: saved.endsAt } },
		);
	}

	/** What the date rules say of an event's times now; one that is as `saved` stays. */
	private async timeProblems({ startsAt, endsAt }: EventTimes, saved?: EventTimes): Promise<ShopEventProblem[]> {
		const found: ShopEventProblem[] = [];
		for (const [target, field, value, record] of [
			['startsAt', TIMES.from, startsAt, {}],
			['endsAt', TIMES.to, endsAt, { start: startsAt }],
		] as const) {
			if (!value) continue;
			const problem = await this.dates.problem(field, value, { person: null, record, saved: saved?.[target] });
			if (problem) found.push(shopEventTimeProblem(target, problem));
		}
		return found;
	}

	private async publishProblems(event: ShopEvent, saved?: EventTimes): Promise<ShopEventProblem[]> {
		const problems = [
			...shopEventPublishProblems(event, this.languages.shop()),
			...(await this.timeProblems(event, saved)),
			...(await this.catalog.unknownItems(event)),
		];
		if (event.type === 'launch') {
			for (const item of await this.catalog.launchItems(event)) {
				if (!item.held && item.gaps.length) {
					problems.push({
						code: 'not_ready',
						target: item.productId,
						locale: null,
						gaps: item.gaps,
						detail: item.title,
					});
				}
			}
		} else {
			const prices = await this.catalog.salePrices(event);
			problems.push(...(await this.catalog.overlaps(event, [...new Set(prices.map((row) => row.productId))])));
		}
		return problems;
	}

	/** The Review tab: items, final prices, problems, and how many the message reaches. */
	async review(id: string): Promise<ShopEventReview> {
		const event = await this.detail(id);
		const [items, prices, recipients] = await Promise.all([
			event.type === 'launch' ? this.catalog.launchItems(event) : Promise.resolve([]),
			event.type === 'sale' ? this.catalog.salePrices(event) : Promise.resolve([]),
			this.messenger.count(),
		]);
		const problems = event.status === 'draft' ? await this.publishProblems(event) : [];
		return { items, prices, problems, recipients };
	}

	/**
	 * Publish arms the event: the shop counts down, and the message is asked for. It answers at once; the timed job
	 * `event-message` sends the message, and stops when the event is cancelled. A draft never runs. An event edited while
	 * it was being checked is checked again as it now is.
	 */
	async publish(id: string, actor: string | null): Promise<ShopEventPublishResult> {
		for (let check = 0; check < PUBLISH_CHECKS; check += 1) {
			const event = await this.detail(id);
			const problems = await this.publishProblems(event);
			if (problems.length) return { published: false, problems, event };
			const now = new Date().toISOString();
			const won = await this.step(async (context) => {
				const armed = await this.events.transition(
					id,
					'draft',
					{
						status: 'scheduled',
						publishedAt: now,
						// The message goes once, on the first Publish. Unpublish and Publish again only finishes one that had
						// not reached everyone; nobody gets it twice.
						...(event.messageSentAt ? {} : { messageQueuedAt: now }),
					},
					event.revision,
				);
				if (armed) await this.record(actor, `event.${armed.type}.publish`, id, {}, context);
				return armed;
			});
			if (!won) continue;
			await this.clock.poke();
			return { published: true, problems: [], event: await this.detail(id) };
		}
		throw stale();
	}

	/** Back to draft before the start: the countdown goes. The message is not sent again. */
	async unpublish(id: string, actor: string | null): Promise<ShopEvent> {
		const event = await this.detail(id);
		const won = await this.step(async (context) => {
			const waiting = await this.events.transition(id, 'scheduled', { status: 'draft', publishedAt: null });
			if (!waiting)
				throw new BadRequestException(
					codedRefusal('event_not_waiting', 'Only an event that has not started can be unpublished', 'event'),
				);
			await this.record(actor, `event.${event.type}.unpublish`, id, {}, context);
			return waiting;
		});
		await this.clock.poke();
		return won;
	}

	/**
	 * Cancel for good. A running sale's prices go back at once. A launch that ran keeps its
	 * items on the shop: taking them off is done per item.
	 */
	async cancel(id: string, actor: string | null): Promise<ShopEvent> {
		const event = await this.detail(id);
		const line = (context?: TransactionContext) =>
			this.record(actor, `event.${event.type}.cancel`, id, { from: event.status }, context);
		// Scheduled or running, whichever it is at the write: a sale that starts at this moment is cancelled all the same.
		const cancelled =
			event.type === 'sale'
				? await this.clock.end(event, new Date(), { cancelled: true, line })
				: await this.step(async (context) => {
						const stopped = await this.events.transition(id, ['scheduled', 'live'], {
							status: 'cancelled',
							cancelledAt: new Date().toISOString(),
						});
						if (stopped) await line(context);
						return !!stopped;
					});
		if (!cancelled)
			throw new BadRequestException(
				codedRefusal('event_not_published', 'Only a published event can be cancelled', 'event'),
			);
		if (event.type === 'launch') await this.clock.poke();
		return this.detail(id);
	}

	/**
	 * Ends a running sale now: prices go back and the record is written. The new end and who set it are one step; the
	 * end itself is the clock's, whose next pass does it when this server stops before it has.
	 */
	async endNow(id: string, actor: string | null): Promise<ShopEvent> {
		const event = await this.detail(id);
		const now = new Date();
		const shortened = await this.step(async (context) => {
			const running =
				event.type === 'sale' ? await this.events.transition(id, 'live', { endsAt: now.toISOString() }) : null;
			if (!running)
				throw new BadRequestException(
					codedRefusal('sale_not_running', 'Only a running sale can end now', 'event'),
				);
			await this.record(actor, 'event.sale.end-now', id, {}, context);
			return running;
		});
		await this.clock.end(shortened, now);
		return this.detail(id);
	}

	/** A 30-minute link the shop opens the popup with, published or not. Only its hash is kept. */
	async previewLink(id: string): Promise<ShopEventPreviewLink> {
		await this.detail(id);
		const token = randomBytes(32).toString('base64url');
		const expiresAt = new Date(Date.now() + PREVIEW_MINUTES * 60_000).toISOString();
		await this.events.setPreview(id, createHash('sha256').update(token).digest('hex'), expiresAt);
		return { token, expiresAt };
	}

	categoryProducts(categoryId: string) {
		return this.catalog.categoryProducts(categoryId);
	}

	tagProducts(tagId: string) {
		return this.catalog.tagProducts(tagId);
	}

	async sendTest(id: string, email: string | null): Promise<{ sent: boolean }> {
		if (!email)
			throw new BadRequestException(
				codedRefusal('no_email_for_test', 'Your account has no email to send a test to', 'email'),
			);
		await this.messenger.test(await this.detail(id), email);
		return { sent: true };
	}

	private async record(
		actor: string | null,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: actor,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'shop_event',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
