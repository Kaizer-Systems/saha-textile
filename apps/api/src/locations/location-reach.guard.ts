import { type CanActivate, type ExecutionContext, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AdminOrderRepository, LocationScope } from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { ADMIN_ORDER_REPOSITORY } from '../infra/tokens';
import { LocationsService } from './locations.service';

/**
 * Store access (V-19; owner, 2026-12-06): "Whichever stores or locations it has access to, those orders he or she
 * will be able to see." A user whose reach is some stores sees and acts on records of those stores only; the owner,
 * the super admin and anyone who may see all reach every store. Records with no store yet stay open to all.
 */

/** The stores a list shows for this reach: null for every store. */
export const listReach = (scope: Pick<LocationScope, 'all' | 'ids'>): string[] | null =>
	scope.all ? null : [...scope.ids];

interface ReachRule {
	/** The route as Fastify names it; the first `:param` is the record's id. */
	readonly route: RegExp;
	/** The record's store, null for none yet, undefined when there is no such record (the handler answers that). */
	locate(id: string): Promise<string | null | undefined>;
	/** The same refusal a missing record gets, so a record out of reach is never shown to exist. */
	readonly missing: () => ReturnType<typeof codedRefusal>;
}

interface ReachRequest {
	principal?: AuthenticatedPrincipal;
	routeOptions?: { url?: string };
	params?: Record<string, string | undefined>;
}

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
	) {
		this.rules = [
			{
				route: /^\/admin\/orders\/:(\w+)(\/|$)/,
				locate: async (id) => {
					const order = await orders.findById(id);
					return order ? (order.shipsFromLocationId ?? null) : undefined;
				},
				missing: () => codedRefusal('order_missing', 'That order does not exist', 'id'),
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
