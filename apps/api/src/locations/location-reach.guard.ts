import { type CanActivate, type ExecutionContext, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type {
	AdjustmentRequestRepository,
	AdminOrderRepository,
	LocationScope,
	PurchaseEntryRepository,
	PurchaseOrderRepository,
	PurchaseReturnRepository,
	StockCountRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import {
	ADJUSTMENT_REQUEST_REPOSITORY,
	ADMIN_ORDER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	STOCK_COUNT_REPOSITORY,
} from '../infra/tokens';
import { LocationsService } from './locations.service';

/**
 * Store access (V-19; owner, 2026-12-06): "Whichever stores or locations it has access to, those orders he or she
 * will be able to see." A user whose reach is some stores sees and acts on records of those stores only; the owner,
 * the super admin and anyone who may see all reach every store. Records with no store yet stay open to all.
 * Purchases, stock counts and adjustments follow the same rule (brief "Locations, refunds and money from abroad" §1
 * and §3, approved 2026-12-07: a location's documents only in your reach).
 */

/** The stores a list shows for this reach: null for every store. */
export const listReach = (scope: Pick<LocationScope, 'all' | 'ids'>): string[] | null =>
	scope.all ? null : [...scope.ids];

interface ReachRule {
	/** The route as Fastify names it; the first `:param` is the record's id. */
	readonly route: RegExp;
	/** The record's store, null for none yet, undefined when there is no such record (the handler answers that). */
	locate(id: string): Promise<string | null | undefined>;
	/**
	 * The same answer the route gives a missing record (its body, or the purchases' "… not found"), so a record out of
	 * reach is never shown to exist.
	 */
	readonly missing: () => ReturnType<typeof codedRefusal> | string;
}

interface ReachRequest {
	principal?: AuthenticatedPrincipal;
	routeOptions?: { url?: string };
	params?: Record<string, string | undefined>;
}

/** How the purchases and stock routes answer a missing record (`missing()` in purchasing-support). */
const notFound = (what: string) => `${what} not found`;

/** A record's location, null when it has none, undefined when there is no such record. */
const placeOf = <T>(record: T | null, location: (found: T) => string | null | undefined) =>
	record ? (location(record) ?? null) : undefined;

/**
 * One check for every admin route under a record's id (registered globally after the session guard), so a route
 * added later under the same path is covered without remembering to opt in.
 */
@Injectable()
export class LocationReachGuard implements CanActivate {
	private readonly rules: readonly ReachRule[];

	constructor(
		@Inject(LocationsService) private readonly locations: Pick<LocationsService, 'scope'>,
		@Inject(ADMIN_ORDER_REPOSITORY) orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(PURCHASE_ORDER_REPOSITORY) purchaseOrders: Pick<PurchaseOrderRepository, 'findById'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) entries: Pick<PurchaseEntryRepository, 'findById'>,
		@Inject(PURCHASE_RETURN_REPOSITORY) returns: Pick<PurchaseReturnRepository, 'findById'>,
		@Inject(STOCK_COUNT_REPOSITORY) counts: Pick<StockCountRepository, 'findById'>,
		@Inject(ADJUSTMENT_REQUEST_REPOSITORY) adjustments: Pick<AdjustmentRequestRepository, 'findById'>,
	) {
		const entryAt = async (id: string) => placeOf(await entries.findById(id), (entry) => entry.locationId);
		const adjustmentAt = async (id: string) =>
			placeOf(await adjustments.findById(id), (request) => request.locationId);
		this.rules = [
			{
				route: /^\/admin\/orders\/:(\w+)(\/|$)/,
				locate: async (id) => placeOf(await orders.findById(id), (order) => order.shipsFromLocationId),
				missing: () => codedRefusal('order_missing', 'That order does not exist', 'id'),
			},
			{
				route: /^\/admin\/purchase-orders\/:(\w+)(\/|$)/,
				locate: async (id) => placeOf(await purchaseOrders.findById(id), (order) => order.deliverToLocationId),
				missing: () => notFound('Purchase order'),
			},
			{
				// The entry's page and everything under it, its receipt print included (/admin/purchases/entries/:id/…).
				route: /^\/admin\/purchases\/entries\/:(\w+)(\/|$)/,
				locate: entryAt,
				missing: () => notFound('Purchase entry'),
			},
			{
				// An entry's Returns tab belongs to the entry.
				route: /^\/admin\/purchase-returns\/for-entry\/:(\w+)(\/|$)/,
				locate: entryAt,
				missing: () => notFound('Purchase entry'),
			},
			{
				route: /^\/admin\/purchase-returns\/:(\w+)(\/|$)/,
				locate: async (id) => placeOf(await returns.findById(id), (doc) => doc.locationId),
				missing: () => notFound('Purchase return'),
			},
			{
				route: /^\/admin\/stock-counts\/:(\w+)(\/|$)/,
				locate: async (id) => placeOf(await counts.findById(id), (count) => count.locationId),
				missing: () => notFound('Stock count'),
			},
			{
				route: /^\/admin\/stock\/adjustments\/:(\w+)(\/|$)/,
				locate: adjustmentAt,
				missing: () => notFound('Adjustment'),
			},
			{
				// Approving or rejecting a write-off, an addition or a count's differences.
				route: /^\/admin\/stock\/approvals\/:(\w+)(\/|$)/,
				locate: adjustmentAt,
				missing: () => notFound('Request'),
			},
		];
	}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context.switchToHttp().getRequest<ReachRequest>();
		const route = request.routeOptions?.url ?? '';
		for (const rule of this.rules) {
			const match = rule.route.exec(route);
			if (!match) continue;
			const id = request.params?.[match[1] as string];
			if (!id || !request.principal) return true;
			const scope = await this.locations.scope(request.principal);
			if (scope.all) return true;
			const locationId = await rule.locate(id);
			if (locationId === undefined || locationId === null || scope.ids.includes(locationId)) return true;
			throw new NotFoundException(rule.missing());
		}
		return true;
	}
}
