import type { LocationStock, OrderRoutingSettings, RoutingCandidate, RoutingPlan } from '@saha-textile/contracts';

/** One stocked line of an order. Lines sharing a `group` (a set's pieces) go from one place together. */
export interface RoutingLine {
	key: string;
	variantId: string;
	quantity: number;
	group?: string | null;
}

export interface RoutingInput {
	/** The order's stocked lines (made-to-order lines and a set's own line carry no stock). */
	lines: readonly RoutingLine[];
	/** The split of those variants' stock by location. */
	stock: readonly LocationStock[];
	/** Locations that may ship an online order: active warehouses that ship online. */
	shippingLocationIds: readonly string[];
	/** The default stock location (the main warehouse), preferred when several have every piece. */
	defaultLocationId: string | null;
	/** Places near the buyer, nearest first (same city, then district, then State); next after the main warehouse. */
	nearLocationIds?: readonly string[];
}

export interface RoutingResult {
	/** Applied now: one place, or (with `auto`) two; null leaves the order Not assigned for a manager. */
	assign: RoutingPlan | null;
	/** What a manager is offered: the plan with no limit on splitting; null when no set of places has every piece. */
	suggestion: RoutingPlan | null;
	candidates: RoutingCandidate[];
}

type Free = Map<string, number>;
const slot = (locationId: string, variantId: string) => `${locationId}\u0000${variantId}`;

/** The lines grouped as they must travel: a set's pieces together, every other line on its own. */
function groupsOf(lines: readonly RoutingLine[]): RoutingLine[][] {
	const groups = new Map<string, RoutingLine[]>();
	for (const line of lines) {
		const key = line.group ? `g:${line.group}` : `l:${line.key}`;
		groups.set(key, [...(groups.get(key) ?? []), line]);
	}
	return [...groups.values()];
}

/** Takes a group's pieces from one place if it holds all of them free; leaves `free` untouched otherwise. */
function take(free: Free, locationId: string, group: readonly RoutingLine[]): boolean {
	const need = new Map<string, number>();
	for (const line of group) need.set(line.variantId, (need.get(line.variantId) ?? 0) + line.quantity);
	for (const [variantId, quantity] of need) if ((free.get(slot(locationId, variantId)) ?? 0) < quantity) return false;
	for (const [variantId, quantity] of need) {
		const key = slot(locationId, variantId);
		free.set(key, (free.get(key) as number) - quantity);
	}
	return true;
}

/** Assigns every group to the first of `places` that can send it whole; null if some group fits none of them. */
function fill(start: Free, groups: readonly RoutingLine[][], places: readonly string[]): RoutingPlan | null {
	const free: Free = new Map(start);
	const lines: Record<string, string> = {};
	for (const group of groups) {
		const place = places.find((locationId) => take(free, locationId, group));
		if (!place) return null;
		for (const line of group) lines[line.key] = place;
	}
	const used = places.filter((locationId) => Object.values(lines).includes(locationId));
	return { places: used, lines };
}

/**
 * Where an order goes from (accounts brief M1, M2; Order to Invoice brief, approved 2026-12-22). Each shipping place is
 * scored by how many of the order's pieces it holds free. Every line goes from one place as a whole, a set's pieces
 * together.
 * - One place has every piece: it goes from there; when several do, the main warehouse first, then a place near the
 *   buyer, then the one listed first.
 * - Two places together have everything: two parcels, the place with more pieces first (`auto` only).
 * - Three or more: it waits for a manager, offered the split worked out (fewest places, most pieces first).
 * `manual` always waits; `auto_no_split` waits unless one place has everything.
 */
export function routeOrder(input: RoutingInput, settings: Pick<OrderRoutingSettings, 'mode'>): RoutingResult {
	const wanted = new Map<string, number>();
	for (const line of input.lines) wanted.set(line.variantId, (wanted.get(line.variantId) ?? 0) + line.quantity);
	const of = [...wanted.values()].reduce((sum, n) => sum + n, 0);
	const free: Free = new Map();
	for (const row of input.stock)
		if (input.shippingLocationIds.includes(row.locationId))
			free.set(slot(row.locationId, row.variantId), Math.max(0, row.onHand - row.held - row.reserved));
	const near = input.nearLocationIds ?? [];
	const rank = (locationId: string) =>
		locationId === input.defaultLocationId
			? -1
			: near.includes(locationId)
				? near.indexOf(locationId)
				: near.length;
	const candidates: RoutingCandidate[] = input.shippingLocationIds.map((locationId) => {
		let has = 0;
		for (const [variantId, quantity] of wanted)
			has += Math.min(free.get(slot(locationId, variantId)) ?? 0, quantity);
		return { locationId, has, of };
	});
	candidates.sort((a, b) => b.has - a.has || rank(a.locationId) - rank(b.locationId));
	if (of === 0) return { assign: null, suggestion: null, candidates };

	const groups = groupsOf(input.lines);
	const ids = candidates.map((c) => c.locationId);
	const byPreference = [...ids].sort((a, b) => rank(a) - rank(b));
	const one = byPreference.map((locationId) => fill(free, groups, [locationId])).find((plan) => plan) ?? null;
	let two: RoutingPlan | null = null;
	for (let i = 0; !one && !two && i < ids.length; i += 1)
		for (let j = i + 1; !two && j < ids.length; j += 1) {
			const plan = fill(free, groups, [ids[i] as string, ids[j] as string]);
			if (plan?.places.length === 2) two = plan;
		}
	const suggestion = one ?? two ?? (ids.length > 2 ? fill(free, groups, ids) : null);
	const assign = settings.mode === 'manual' ? null : settings.mode === 'auto_no_split' ? one : (one ?? two);
	return { assign, suggestion, candidates };
}
