import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, type OnModuleInit, Optional } from '@nestjs/common';
import type { AuditLog, Product, SaleRecord, ShopEvent } from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type OrderRepository,
	type ProductRepository,
	type ShopEventRepository,
	billedUnits,
	dueTransition,
	nextBoundary,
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
} from '../infra/tokens';
import { EventCatalog } from './event-catalog';
import type { SalePriceBook } from './sale-price-book';

/** The catch-up sweep: a server that was down acts within a minute of coming back. */
export const EVENT_SWEEP_MS = 60_000;
/** The clock's lease: one copy runs it at a time; a copy that stops lets it lapse after this. */
export const EVENT_CLOCK_LEASE_MS = 2 * EVENT_SWEEP_MS;

/**
 * Starts and ends events on time.
 *
 * The timed job `event-clock` runs every minute in one API copy at a time (a lease): it looks for
 * events whose moment has come, then waits for each start or end that falls before its next run,
 * so the shop changes on the second. Each step is a single conditional write (`scheduled → live`,
 * `live → ended`), so a pass that overlaps another (an admin change, a lapsed lease) runs it once.
 * Sale prices themselves follow the clock in `SalePriceBook`; this only does what has to happen
 * once: launch items going live, search and listings re-read, the record.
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

	async start(event: ShopEvent, now = new Date()): Promise<void> {
		// Only the event as this pass read it: one changed since (its start moved, say) is read again by the next pass.
		const won = await this.events.transition(
			event.id,
			'scheduled',
			{ status: 'live', startedAt: now.toISOString() },
			event.revision,
		);
		if (!won) return;
		if (won.type === 'launch') {
			const report = await this.runLaunch(won);
			// The report alone: the items took their time, and the event may have been cancelled meanwhile.
			await this.events.noteLaunch(won.id, report);
			await this.record('event.launch.start', won.id, {
				live: report.liveProductIds.length,
				failed: report.failed.length,
				skipped: report.skippedProductIds.length,
			});
		} else {
			await this.book.refresh();
			await this.reindex(this.book.productsIn(won.id));
			await this.record('event.sale.start', won.id, { products: this.book.productsIn(won.id).length });
		}
	}

	/** Each item checked again; one edited since Publish that now fails stays draft and is listed. */
	private async runLaunch(event: ShopEvent) {
		const report = {
			liveProductIds: [] as string[],
			liveCategoryIds: [] as string[],
			skippedProductIds: [] as string[],
			failed: [] as { productId: string; gaps: { field: string; locale: string | null }[] }[],
		};
		report.liveCategoryIds = await this.catalog.liveCategories(event.launch.categoryIds);
		// One product may be picked alone, sit in a category and have a tag: it is tried, and reported, once.
		for (const productId of new Set([...event.launch.productIds, ...(await this.draftsInGroups(event))])) {
			const product = await this.products.findById(productId, 'admin');
			if (!product || product.status === 'discontinued') continue;
			if (product.status === 'live') {
				report.skippedProductIds.push(productId);
				continue;
			}
			try {
				const result = await this.builder.goLive(productId, null);
				if (result.live) report.liveProductIds.push(productId);
				else report.failed.push({ productId, gaps: result.gaps });
			} catch (error) {
				report.failed.push({ productId, gaps: [{ field: 'error', locale: null }] });
				this.logger.warn(
					`Launch item ${productId} failed: ${error instanceof Error ? error.message : 'unknown'}`,
				);
			}
		}
		return report;
	}

	/** What the launch's categories hold and its tags are on, at this moment: one tagged later does not go live. */
	private async draftsInGroups(event: ShopEvent): Promise<string[]> {
		const held = new Set(event.launch.heldProductIds);
		const inCategories = await this.catalog.inCategories(event.launch.categoryIds);
		return [...inCategories, ...(await this.catalog.withTags(event.launch.tagIds))]
			.filter((product) => !held.has(product.id))
			.map((product) => product.id);
	}

	/**
	 * A running sale ends: prices go back by themselves; the record keeps what it sold. Only the sale as it was read: one
	 * whose end was moved since runs on. A cancelled sale stops as it stands, started or not. False when it did not.
	 */
	async end(event: ShopEvent, now = new Date(), cancelled = false): Promise<boolean> {
		const productIds = this.book.productsIn(event.id);
		const won = cancelled
			? await this.events.transition(event.id, ['scheduled', 'live'], {
					status: 'cancelled',
					cancelledAt: now.toISOString(),
				})
			: await this.events.transition(
					event.id,
					'live',
					{
						status: 'ended',
						endedAt: now.toISOString(),
						saleRecord: await this.saleRecord(event, now),
						// The record keeps every SKU's prices; the working rules are not needed again.
						sale: { categories: [], tags: [], products: [], includeSets: false },
					},
					event.revision,
				);
		if (!won) return false;
		// The ended or cancelled sale leaves every copy's book.
		await this.book.changed();
		await this.reindex(productIds);
		await this.record(cancelled ? 'event.sale.cancel' : 'event.sale.end', won.id, { products: productIds.length });
		return true;
	}

	/** Each SKU's normal and sale price, and what the sale's window sold, from paid orders. */
	private async saleRecord(event: ShopEvent, now: Date): Promise<SaleRecord> {
		const prices = await this.catalog.salePrices(event);
		const sold =
			this.orders && event.startsAt
				? await this.orders.listPaidLinesBetween(
						event.startsAt,
						now.toISOString(),
						prices.map((row) => row.productId),
					)
				: [];
		const rows = prices
			.filter((row) => row.saleINR !== null)
			.map((row) => {
				const lines = sold.filter((line) => line.sku === row.sku && line.productId === row.productId);
				const unitsSold = lines.reduce((sum, line) => sum + line.quantity, 0);
				const revenueINR = lines.reduce((sum, line) => sum + line.lineTotalINR, 0);
				// Cloth is counted in tenths of a metre and priced by the metre.
				const normalWorthINR = row.normalINR * billedUnits(unitsSold, row.soldBy);
				return {
					productId: row.productId,
					productTitle: row.productTitle,
					sku: row.sku,
					normalINR: row.normalINR,
					saleINR: row.saleINR as number,
					unitsSold,
					revenueINR: Math.round(revenueINR),
					discountINR: Math.max(0, Math.round(normalWorthINR - revenueINR)),
				};
			});
		return {
			rows,
			orders: new Set(sold.map((line) => line.orderId)).size,
			unitsSold: rows.reduce((sum, row) => sum + row.unitsSold, 0),
			revenueINR: rows.reduce((sum, row) => sum + row.revenueINR, 0),
			discountINR: rows.reduce((sum, row) => sum + row.discountINR, 0),
		};
	}

	/** Search, price filters and sorting read the new prices. */
	async reindex(productIds: readonly string[]): Promise<void> {
		if (!productIds.length) return;
		const found = await Promise.all(productIds.map((id) => this.products.findById(id, 'admin')));
		await this.catalogService.syncSearchMany(found.filter((product): product is Product => !!product));
	}

	private async record(action: string, entityId: string, metadata: Record<string, unknown>) {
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
		await this.audit.append(entry);
	}
}
