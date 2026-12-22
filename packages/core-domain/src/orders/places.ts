import type { Order, OrderLine, RoutingPlan } from '@saha-textile/contracts';

/** A line's key on routing plans and pop-ups: its id (older lines without one: the SKU). */
export const orderLineKey = (line: Pick<OrderLine, 'lineId' | 'sku'>): string => line.lineId ?? line.sku;

/** The place a line's pieces go from: its own on an order that goes from several places, else the order's. */
export function lineFrom(
	order: Pick<Order, 'shipsFromLocationId'>,
	line: Pick<OrderLine, 'fromLocationId'>,
): string | null {
	return line.fromLocationId ?? order.shipsFromLocationId ?? null;
}

/** The places an order goes from, the main place first; empty while it is Not assigned. */
export function placesOf(order: Pick<Order, 'shipsFromLocationId' | 'lines'>): string[] {
	const main = order.shipsFromLocationId ?? null;
	const places = main ? [main] : [];
	for (const line of order.lines) {
		const at = line.fromLocationId ?? null;
		if (at && !places.includes(at)) places.push(at);
	}
	return places;
}

/** It goes from more than one place (Order to Invoice brief: one stock-out note and one invoice per place). */
export const isSplit = (order: Pick<Order, 'shipsFromLocationId' | 'lines'>): boolean => placesOf(order).length > 1;

/** The line a line travels with: a set's pieces and a free item's product travel under their top line. */
export function travelGroup(lines: readonly OrderLine[], line: OrderLine): string {
	let at = line;
	for (let hops = 0; at.parentLineId && hops < lines.length; hops += 1) {
		const parent = lines.find((l) => l.lineId === at.parentLineId);
		if (!parent) break;
		at = parent;
	}
	return orderLineKey(at);
}

/**
 * An order with a routing plan applied: its main place, and on a split each line's own place (a set's own line and a
 * made-to-order line take their group's place, or the main one). One place, or no plan, clears every line's own place.
 */
export function withPlan<T extends Pick<Order, 'shipsFromLocationId' | 'lines'>>(
	order: T,
	plan: RoutingPlan | null,
): T {
	const main = plan?.places[0] ?? null;
	if (!plan || plan.places.length < 2)
		return {
			...order,
			shipsFromLocationId: main,
			lines: order.lines.map((line) => (line.fromLocationId ? { ...line, fromLocationId: null } : line)),
		};
	const byGroup = new Map<string, string>();
	for (const line of order.lines) {
		const at = plan.lines[orderLineKey(line)];
		if (at) byGroup.set(travelGroup(order.lines, line), at);
	}
	return {
		...order,
		shipsFromLocationId: main,
		lines: order.lines.map((line) => ({
			...line,
			fromLocationId: plan.lines[orderLineKey(line)] ?? byGroup.get(travelGroup(order.lines, line)) ?? main,
		})),
	};
}
