import {
	BadRequestException,
	type CanActivate,
	type ExecutionContext,
	ForbiddenException,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
	EVERY_PLACE,
	type LocationScope,
	placeIds,
	placeIn,
	type PlaceReach,
	type PlaceSet,
	placeVerdict,
} from '@saha-textile/core-domain';

import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { codedRefusal } from '../common/coded-refusal';
import { PLACE_KEY, type PlaceMark } from './place.decorator';
import { type PlaceResolver, PlaceResolvers } from './place-resolvers';

/**
 * Store access (V-19; owner, 2026-12-06; Users and Roles round 3 as decided 2026-12-23). What a person may see and
 * change comes only from the mark each location has on their card: Works here (see and act), Can only look (see),
 * anything else no access. The header pill and the old "May switch" switch decide nothing here.
 */

/** The stores a list shows for this scope: null for every store. Kept for the callers written before `PlaceSet`. */
export const listReach = (scope: Pick<LocationScope, 'all' | 'ids'>): string[] | null =>
	scope.all ? null : [...scope.ids];

/**
 * The locations a list shows this person, as the list filters take it: null for every location, else exactly
 * these, and an empty list is nothing (audit IB-1). Read from the reach the place guard left on the principal, so a
 * caller with no reach (a route with no place mark, a call outside a request) is shown nothing rather than all.
 */
export const seeList = (principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined): string[] | null =>
	principal?.reach ? placeIds(principal.reach.see) : [];

/**
 * The same for a service that is also called outside a request (a job, a unit test with a bare principal): with no
 * reach on the principal it keeps `fallback`, the list it showed before (the locations the person works at).
 */
export const seeListOr = (
	principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined,
	fallback: string[] | null,
): string[] | null => (principal?.reach ? placeIds(principal.reach.see) : fallback);

/** Whether a person may see a location, by the reach on the principal; false with none. */
export const seesPlace = (principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined, locationId: string): boolean =>
	!!principal?.reach && placeIn(principal.reach.see, locationId);

/** The same for the locations a person may change something at. */
export const actList = (principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined): string[] | null =>
	principal?.reach ? placeIds(principal.reach.act) : [];

/**
 * Refuses a write that names, deeper than the place mark can read (a line of a bill, a row of a list), a location the
 * person does not work at. Outside a request (no reach on the principal: a job) nothing is checked.
 */
export function mustWorkAt(
	principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined,
	locationIds: readonly (string | null | undefined)[],
): void {
	const act = principal?.reach?.act;
	if (act && locationIds.some((id) => !!id && !placeIn(act, id))) throw placeRefused();
}

/** The rows of a list at the locations a person may see; a row with no location is the whole company's. */
export function seenRows<T>(
	principal: Pick<AuthenticatedPrincipal, 'reach'> | undefined,
	rows: readonly T[],
	locationsOf: (row: T) => readonly (string | null | undefined)[],
): T[] {
	const see = principal?.reach?.see;
	if (!see) return [];
	if (see.every) return [...rows];
	return rows.filter((row) => {
		const ids = locationsOf(row).filter((id): id is string => !!id);
		// No location of its own: seen by anyone who has at least one, as a record not placed yet is.
		return ids.length ? ids.some((id) => placeIn(see, id)) : see.ids.length > 0;
	});
}

/** The one coded reason of a place refusal; the admin words it in English and Bengali (`place_refused`). */
export const PLACE_REFUSED = 'location_out_of_scope';
/** A new record, or a step, whose request names no location. */
export const PLACE_NEEDED = 'location_needed';

/**
 * A person who may look and may not change: the record opens for them, so the answer may say so in words. `every`
 * marks a figure of the whole company, which opens only for people whose reach is every location.
 */
export const placeRefused = (every = false): ForbiddenException =>
	new ForbiddenException(
		codedRefusal(
			PLACE_REFUSED,
			every
				? 'This covers every location, so it opens only for people who have every location.'
				: 'You do not work at this location, so you can look and cannot change anything here.',
			'location',
			every ? { every: 1 } : undefined,
		),
	);

/** A write that names no location is refused, never given one silently (audit A-02). */
export const placeNeeded = (field: string): BadRequestException =>
	new BadRequestException(codedRefusal(PLACE_NEEDED, 'Choose the location this is for.', field));

/**
 * A record that is not named by the request, for a person who must be able to look at it: the answer to a save that was
 * done already. Judged by where the record is now, and refused as a record that isn't there. No reach shows nothing.
 */
export async function mustSeeRecord(reach: PlaceReach | undefined, resolver: PlaceResolver, id: string): Promise<void> {
	if (reach?.see.every) return;
	const places = reach && (await resolver.locate(id, {}));
	if (places && placeVerdict(reach, places, 'see') !== 'none') return;
	throw new NotFoundException(resolver.missing());
}

interface PlaceRequest {
	principal?: AuthenticatedPrincipal;
	params?: Record<string, unknown>;
	query?: Record<string, unknown>;
	body?: unknown;
}

/** The ids a request names in one field: a single id, or a list of them. Anything else names none. */
function namedIds(holder: unknown, field: string): string[] {
	const value = holder && typeof holder === 'object' ? (holder as Record<string, unknown>)[field] : undefined;
	const all = Array.isArray(value) ? value : [value];
	return all.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

/**
 * The one place check (registered globally, after the session guard). It reads the route's marks
 * (`place.decorator.ts`), asks the record kind's resolver for the record's locations, and applies core's
 * `placeVerdict`. It also leaves the person's reach on the principal for the handlers and services that limit a list
 * themselves (`@Reach()`, `seeList`).
 *
 * How it answers:
 * - a record outside the person's reach, and a record that does not exist, get the SAME not-found body, made here
 *   for both, so the answer never tells whether another location holds such a record (audit D-05);
 * - a record the person may look at and not change gets 403 with the coded reason `location_out_of_scope`;
 * - a write that names no location gets 400 `location_needed`.
 */
@Injectable()
export class LocationReachGuard implements CanActivate {
	constructor(
		private readonly reflector: Reflector,
		private readonly access: AccessService,
		private readonly resolvers: PlaceResolvers,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const marks = this.reflector.getAllAndOverride<PlaceMark[] | undefined>(PLACE_KEY, [
			context.getHandler(),
			context.getClass(),
		]);
		const request = context.switchToHttp().getRequest<PlaceRequest>();
		const principal = request.principal;
		// A shopper's routes and public routes carry no marks; a mark is about staff.
		if (!marks?.length || !principal || principal.audience !== 'admin') return true;
		// A route that is not bound to a location needs no reach worked out.
		if (marks.every((mark) => mark.how === 'free')) return true;
		const { reach, activeIds } = await this.reachOf(principal);
		principal.reach = reach;
		for (const mark of marks) await this.check(mark, reach, activeIds, request);
		return true;
	}

	/** An Administrator reaches every location without a read; anyone else by the marks on their card. */
	private async reachOf(principal: AuthenticatedPrincipal): Promise<{ reach: PlaceReach; activeIds: string[] }> {
		if (principal.administrator) return { reach: { see: EVERY_PLACE, act: EVERY_PLACE }, activeIds: [] };
		const { reach, activeIds } = await this.access.reach({ userId: principal.userId, administrator: false });
		return { reach, activeIds };
	}

	private async check(
		mark: PlaceMark,
		reach: PlaceReach,
		activeIds: readonly string[],
		request: PlaceRequest,
	): Promise<void> {
		if (mark.how === 'free') return;
		if (mark.how === 'reach') {
			// Looking alone never acts: a step limited to where the person works needs them to work somewhere.
			if (mark.need === 'act' && !reach.act.every && !reach.act.ids.length) throw placeRefused();
			return;
		}
		if (mark.how === 'every') {
			// "Every location" is said on the person's card, or is simply true: they have each location the company
			// has open today (in a business with one location, everyone who works there).
			const within = reach[mark.need];
			if (!within.every && !activeIds.every((id) => within.ids.includes(id))) throw placeRefused(true);
			return;
		}
		if (mark.how === 'named') {
			const ids = namedIds(request[mark.from], mark.field);
			if (!ids.length) {
				if (mark.required) throw placeNeeded(mark.field);
				return;
			}
			const within: PlaceSet = reach[mark.need];
			if (ids.some((id) => !placeIn(within, id))) throw placeRefused();
			return;
		}
		// Someone whose reach is every location is refused nothing here: the handler answers a missing record itself.
		if (reach[mark.need === 'see' ? 'see' : 'act'].every) return;
		const resolver = this.resolvers.of(mark.kind);
		const id = namedIds(request[mark.from], mark.param)[0];
		// A query or a body that names no record: nothing to judge here, the handler answers it.
		if (!id && mark.from !== 'params') return;
		const places = id ? await resolver.locate(id, request.params ?? {}) : undefined;
		if (places === undefined) throw new NotFoundException(resolver.missing());
		const verdict = placeVerdict(reach, places, mark.need);
		if (verdict === 'none') throw new NotFoundException(resolver.missing());
		if (verdict === 'look_only') throw placeRefused();
	}
}
