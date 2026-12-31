import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { AuditLog, LaunchList, LaunchReport, Product, SaleRecord, ShopEvent } from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type OrderRepository,
	type ProductRepository,
	type ShopEventRepository,
	type TransactionContext,
	type TransactionManagerPort,
	dueTransition,
	nextBoundary,
	saleRecordOf,
} from '@saha-textile/core-domain';

import { CatalogService } from '../catalog/catalog.service';
import { ProductBuilderService } from '../catalog/product-builder.service';
import { pause } from '../infra/cluster/cluster-config';
import { defineJob, ScheduledJobs } from '../infra/cluster/scheduled-jobs';
import { StartupTasks } from '../infra/cluster/startup-tasks';
import {
	AUDIT_LOG_REPOSITORY,
	ORDER_REPOSITORY,
	PRODUCT_REPOSITORY,
	SALE_PRICE_BOOK,
	SHOP_EVENT_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { EventCatalog } from './event-catalog';
import type { SalePriceBook } from './sale-price-book';

/** The catch-up sweep: a server that was down acts within a minute of coming back. */
export const EVENT_SWEEP_MS = 60_000;
/** The clock's lease: one copy runs it at a time; a copy that stops lets it lapse after this. */
export const EVENT_CLOCK_LEASE_MS = 2 * EVENT_SWEEP_MS;

/** How many of a launch's picked products are read at a time. */
const PAGE = 200;

/** Thrown in the step that puts a launch's product live: the launch is over, or another server has put it live. */
class LaunchItemTaken extends Error {}

/**
 * Starts and ends events on time.
 *
 * The timed job `event-clock` runs every minute in one API copy at a time (a lease): it looks for
 * events whose moment has come, then waits for each start or end that falls before its next run,
 * so the shop changes on the second. Each step is a single conditional write (`scheduled → live`,
 * `live → ended`), so a pass that overlaps another (an admin change, a lapsed lease) runs it once.
 * Sale prices themselves follow the clock in `SalePriceBook`; this only does what has to happen
 * once: launch items going live, search and listings re-read, the record.
 *
 * Copied value: a search entry holds its product's sale price. It follows a sale's start, end and change by the search
 * change queue, asked for in the same transaction as the change, then sent at once.
 */
@Injectable()
export class EventClock implements OnModuleInit {
	private readonly logger = new Logger('EventClock');

	constructor(
		@Inject(SHOP_EVENT_REPOSITORY) private readonly events: ShopEventRepository,
		@Inject(SALE_PRICE_BOOK) private readonly book: SalePriceBook,
		@Inject(PRODUCT_REPOSITORY) private readonly products: ProductRepository,
		private readonly catalog: EventCatalog,
		private readonly builder: ProductBuilderService,
		private readonly catalogService: CatalogService,
		@Optional() @Inject(ORDER_REPOSITORY) private readonly orders: OrderRepository | null = null,
		@Optional() @Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository | null = null,
		@Optional() @Inject(ScheduledJobs) private readonly jobs: ScheduledJobs | null = null,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	onModuleInit(): void {
		// Every copy prices from the book: read at start, then kept current by its change record.
		this.startup?.register({
			name: 'sale-price-book',
			safeTwice: 'read',
			run: async () => {
				await this.book.refresh();
			},
		});
		this.jobs?.register(
			defineJob({
				name: 'event-clock',
				every: EVENT_SWEEP_MS,
				leaseMs: EVENT_CLOCK_LEASE_MS,
				// Every minute: a run row only when an event started or ended.
				record: 'work-only',
				run: ({ signal }) => this.tick(signal),
			}),
		);
	}

	/** After an admin change: every copy reads the sale prices again, and this copy acts on any moment that has come. */
	async poke(): Promise<void> {
		await this.book.changed();
		await this.sweep();
	}

	/**
	 * One run of the timed job: a pass now, then a pass at each start or end that falls before the next run, on the
	 * second. Stops when the job is told to, or when a moment already due was not acted on (the next run retries).
	 */
	async tick(signal: AbortSignal, until = Date.now() + EVENT_SWEEP_MS): Promise<string | undefined> {
		let steps = 0;
		for (;;) {
			const startedAt = Date.now();
			const pass = await this.pass(new Date(startedAt));
			steps += pass.steps;
			const next = pass.next;
			if (signal.aborted || next === undefined || next >= until || next <= startedAt) break;
			await pause(Math.max(0, next - Date.now()) + 50);
		}
		return steps ? `${steps} started or ended` : undefined;
	}

	/** One pass now. Overlapping passes are safe: each start or end is one conditional write. */
	async sweep(now = new Date()): Promise<void> {
		await this.pass(now);
	}

	/** The steps that were due, and the next start or end still to come (ms), or none. */
	private async pass(now: Date): Promise<{ steps: number; next: number | undefined }> {
		try {
			let steps = 0;
			for (const event of await this.events.listPublished()) {
				const due = dueTransition(event, now);
				if (due === 'start') await this.start(event, now);
				else if (due === 'go_on') await this.goOn(event, event.launchList as LaunchList);
				else if (due === 'end') await this.end(event, now);
				if (due) steps += 1;
			}
			return { steps, next: this.nextOf(await this.events.listPublished()) };
		} catch (error) {
			this.logger.error(`Event sweep failed: ${error instanceof Error ? error.message : 'unknown'}`);
			return { steps: 0, next: undefined };
		}
	}

	private nextOf(published: readonly ShopEvent[]): number | undefined {
		return published
			.map((event) => nextBoundary(event))
			.filter((at): at is string => !!at)
			.map((at) => Date.parse(at))
			.sort((a, b) => a - b)[0];
	}

	/** Starts an event, once: only as this pass read it. One changed since (its start moved, say) is read by the next. */
	async start(event: ShopEvent, now = new Date()): Promise<void> {
		if (event.type === 'launch') return this.startLaunch(event, now);
		const reached = await this.book.reachedBy(event);
		const started = await this.step(async (context) => {
			if (!(await this.begin(event, now))) return false;
			await this.catalogService.askForSearch(reached);
			await this.record('event.sale.start', event.id, { products: reached.length }, context);
			return true;
		});
		if (!started) return;
		await this.book.refresh();
		await this.reindexSale(event.id, reached);
	}

	private begin(event: ShopEvent, now: Date): Promise<ShopEvent | null> {
		const patch = { status: 'live', startedAt: now.toISOString() } as const;
		return this.events.transition(event.id, 'scheduled', patch, event.revision);
	}

	/**
	 * A launch starts with its list of items and its categories on the shop menu, in one step. Its products take their
	 * time, one after another; a server that stops meanwhile leaves the list, and the clock goes on with it (`goOn`).
	 */
	private async startLaunch(event: ShopEvent, now: Date): Promise<void> {
		const list = await this.launchList(event);
		const started = await this.step(async (context) => {
			if (!(await this.begin(event, now))) return null;
			const liveCategoryIds = await this.catalog.liveCategories(event.launch.categoryIds);
			await this.record('event.launch.start', event.id, { products: list.productIds.length }, context);
			return this.events.transition(event.id, 'live', {
				launchList: { ...list, liveCategoryIds, liveProductIds: [] },
			});
		});
		if (started?.launchList) await this.goOn(started, started.launchList);
	}

	/**
	 * What the launch puts live, read once: the products picked alone, then those its categories hold and its tags are on
	 * at this moment; one tagged later does not go live. One product may be all three: it is listed once.
	 */
	private async launchList(event: ShopEvent): Promise<Pick<LaunchList, 'productIds' | 'skippedProductIds'>> {
		const held = new Set(event.launch.heldProductIds);
		const picked = await this.picked(event.launch.productIds);
		const inGroups = [
			...(await this.catalog.inCategories(event.launch.categoryIds)),
			...(await this.catalog.withTags(event.launch.tagIds)),
		].filter((product) => !held.has(product.id));
		const items = new Map<string, boolean>();
		for (const product of [...picked, ...inGroups])
			if (product.status !== 'discontinued') items.set(product.id, product.status === 'live');
		const those = (live: boolean) => [...items].flatMap(([id, isLive]) => (isLive === live ? [id] : []));
		return { productIds: those(false), skippedProductIds: those(true) };
	}

	/** The products picked one by one, in the order they were picked, read a page at a time. */
	private async picked(ids: readonly string[]): Promise<Product[]> {
		const found = new Map<string, Product>();
		for (let from = 0; from < ids.length; from += PAGE) {
			const part = ids.slice(from, from + PAGE);
			const { items } = await this.products.list({
				audience: 'admin',
				ids: part,
				page: 1,
				pageSize: part.length,
			});
			for (const product of items) found.set(product.id, product);
		}
		return ids.flatMap((id) => found.get(id) ?? []);
	}

	/**
	 * Goes through a launch's list and notes what it did. Safe to run again, and on two servers at once: each product is
	 * noted on the launch in the step that puts it live (`noteLaunched`), so it goes live once, also when somebody takes
	 * it off the shop meanwhile, and none goes live after a cancel. One put live or taken off by hand since the start
	 * stays as it is. Each item is checked again; one edited since Publish that now fails stays draft and is listed.
	 */
	private async goOn(event: ShopEvent, list: LaunchList): Promise<void> {
		const failed: LaunchReport['failed'] = [];
		const skipped = [...list.skippedProductIds];
		const alreadyLive = new Set(list.liveProductIds);
		for (const productId of list.productIds) {
			if (alreadyLive.has(productId)) continue;
			const product = await this.products.findById(productId, 'admin');
			if (!product || product.status === 'discontinued') continue;
			if (product.status === 'live') {
				skipped.push(productId);
				continue;
			}
			const { liveAt, disabledAt } = product.lifecycle;
			if ([liveAt, disabledAt].some((at) => at && event.startedAt && at >= event.startedAt)) continue;
			try {
				const result = await this.builder.goLive(productId, null, async () => {
					if (!(await this.events.noteLaunched(event.id, productId))) throw new LaunchItemTaken();
				});
				// Live, but by hand at this very moment, unless the launch noted it: the report tells the two apart.
				if (result.live) skipped.push(productId);
				else failed.push({ productId, gaps: result.gaps });
			} catch (error) {
				if (error instanceof LaunchItemTaken) {
					if ((await this.events.findById(event.id))?.status === 'live') continue;
					break;
				}
				failed.push({ productId, gaps: [{ field: 'error', locale: null }] });
				this.logger.warn(
					`Launch item ${productId} failed: ${error instanceof Error ? error.message : 'unknown'}`,
				);
			}
		}
		await this.step((context) => this.noteReport(event.id, { failed, skipped }, context));
	}

	/**
	 * The report alone: the items took their time, and the event may have been cancelled meanwhile. What went live is read
	 * from the launch itself, so it names those another server put live as well.
	 */
	private async noteReport(
		eventId: string,
		{ failed, skipped }: { failed: LaunchReport['failed']; skipped: readonly string[] },
		context?: TransactionContext,
	): Promise<void> {
		const list = (await this.events.findById(eventId))?.launchList;
		if (!list) return;
		const isLive = new Set(list.liveProductIds);
		const report: LaunchReport = {
			liveProductIds: list.productIds.filter((id) => isLive.has(id)),
			liveCategoryIds: list.liveCategoryIds,
			skippedProductIds: skipped.filter((id) => !isLive.has(id)),
			failed: failed.filter(({ productId }) => !isLive.has(productId)),
		};
		if (!(await this.events.noteLaunch(eventId, report))) return;
		const counts = {
			live: report.liveProductIds.length,
			failed: report.failed.length,
			skipped: report.skippedProductIds.length,
		};
		await this.record('event.launch.report', eventId, counts, context);
	}

	/**
	 * A running sale ends: prices go back by themselves; the record keeps what it sold. Only the sale as it was read: one
	 * whose end was moved since runs on. A cancelled sale stops as it stands, started or not. False when it did not.
	 *
	 * The end, its line in the edit log, the line of the person who asked for it and the request for search are one step.
	 */
	async end(
		event: ShopEvent,
		now = new Date(),
		asked: { cancelled?: boolean; line?: (context?: TransactionContext) => Promise<void> } = {},
	): Promise<boolean> {
		const reached = await this.book.reachedBy(event);
		const record = asked.cancelled ? null : await this.saleRecord(event);
		const won = await this.step(async (context) => {
			const over = record
				? await this.events.transition(
						event.id,
						'live',
						{
							status: 'ended',
							endedAt: now.toISOString(),
							saleRecord: record,
							// The record keeps every SKU's prices; the working rules are not needed again.
							sale: { categories: [], tags: [], products: [], includeSets: false },
						},
						event.revision,
					)
				: await this.events.transition(event.id, ['scheduled', 'live'], {
						status: 'cancelled',
						cancelledAt: now.toISOString(),
					});
			if (!over) return false;
			const action = record ? 'event.sale.end' : 'event.sale.cancel';
			await this.catalogService.askForSearch(reached);
			await this.record(action, over.id, { products: reached.length }, context);
			await asked.line?.(context);
			return true;
		});
		if (!won) return false;
		// The ended or cancelled sale leaves every copy's book.
		await this.book.changed();
		await this.catalogService.searchNow(reached);
		return true;
	}

	/** Each SKU's normal and sale price, and what was sold in the sale, from the paid order lines that name it. */
	private async saleRecord(event: ShopEvent): Promise<SaleRecord> {
		const prices = (await this.catalog.salePrices(event)).flatMap(
			({ productId, productTitle, sku, normalINR, saleINR }) =>
				saleINR === null ? [] : [{ productId, productTitle, sku, normalINR, saleINR }],
		);
		return saleRecordOf(prices, (await this.orders?.listPaidLinesInSale(event.id)) ?? []);
	}

	/** Every product a sale reaches in one of these states of it: as it was, and as it is after a change. */
	async reached(...states: readonly ShopEvent[]): Promise<string[]> {
		const ids = new Set<string>();
		for (const sale of states) for (const id of await this.book.reachedBy(sale)) ids.add(id);
		return [...ids];
	}

	/** Asks for these products in search, inside the step of the change that moves their sale price. */
	askForSearch(productIds: readonly string[]): Promise<void> {
		return this.catalogService.askForSearch(productIds);
	}

	/** Search at once after a sale was started or changed. Those that joined it since the step are asked for here. */
	async reindexSale(eventId: string, asked: readonly string[]): Promise<void> {
		const known = new Set(asked);
		const joined = this.book.productsIn(eventId).filter((id) => !known.has(id));
		if (joined.length) await this.catalogService.askForSearch(joined);
		await this.catalogService.searchNow([...joined, ...asked]);
	}

	private step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	private async record(
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	) {
		if (!this.audit) return;
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: null,
			targetUserId: null,
			audience: 'system',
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
