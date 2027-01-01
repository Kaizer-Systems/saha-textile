import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type { Location, Order, RoutingPlan, ShipsFromView, ShipsFromWrite } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type AuditLogRepository,
	defaultStockLocation,
	invoicedPieces,
	lineDecided,
	lineFrom,
	type LocationRepository,
	orderLineKey,
	placesOf,
	routeOrder,
	StaleRevisionError,
	type StockMovementPort,
	type TaxInvoiceRepository,
	type TransactionManagerPort,
	withPlan,
} from '@saha-textile/core-domain';

import { historyEntry, metaOf } from '../admin-orders/admin-orders.service';
import { OrderStock } from '../admin-orders/order-stock';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	LOCATION_REPOSITORY,
	STOCK_MOVEMENT,
	TAX_INVOICE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { codedRefusal } from '../common/coded-refusal';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { OrderPictures } from '../orders/order-pictures';
import { TransfersService } from '../transfers/transfers.service';
import { OrderRoutingService } from './order-routing.service';

const CLOSED: readonly Order['status'][] = ['shipped', 'out_for_delivery', 'delivered', 'not_delivered', 'cancelled'];

type ViewLine = { lineId: string; sku: string; title: string; quantity: number; variantId: string; at: string | null };

/**
 * "Ship from one location after a transfer of the missing piece" (Order to Invoice brief, picture 8): the place with
 * the most pieces keeps what it has; each piece it lacks is asked from another place that holds it free, a line from
 * several places if need be. Null when that place already has everything, or a piece is nowhere free.
 */
export function afterTransferPlan(
	lines: readonly Pick<ViewLine, 'lineId' | 'quantity' | 'variantId'>[],
	freeAt: (variantId: string, locationId: string) => number,
	placeIds: readonly string[],
	target: string | undefined,
): ShipsFromView['afterTransfer'] {
	if (!target) return null;
	const left = new Map<string, number>();
	const free = (variantId: string, locationId: string) =>
		left.get(`${locationId}|${variantId}`) ?? freeAt(variantId, locationId);
	const use = (variantId: string, locationId: string, quantity: number) =>
		left.set(`${locationId}|${variantId}`, free(variantId, locationId) - quantity);
	const asks: { lineId: string; fromLocationId: string; quantity: number }[] = [];
	for (const line of lines) {
		const here = Math.min(free(line.variantId, target), line.quantity);
		use(line.variantId, target, here);
		let missing = line.quantity - here;
		for (const from of placeIds) {
			if (!missing || from === target) continue;
			const take = Math.min(free(line.variantId, from), missing);
			if (take <= 0) continue;
			use(line.variantId, from, take);
			asks.push({ lineId: line.lineId, fromLocationId: from, quantity: take });
			missing -= take;
		}
		if (missing) return null;
	}
	return asks.length ? { locationId: target, asks } : null;
}

/**
 * An order's "ships from" places (accounts brief M1, as drawn; D14; Order to Invoice brief, approved 2026-12-22). The
 * card shows each piece's free stock at each shipping place and, while it waits, the plan routing would choose; Assign
 * sends it from one place, splits it into two parcels from two places, or sends it from one place after a transfer of
 * the missing pieces. Held pieces move with it in one transaction: released where they were kept, kept again where each
 * line now goes from. Every change is written to the order's history (who, from where to where) and the audit log.
 * Changing it needs Order › Edit (round 3), among the places the person works at.
 *
 * OS-05 (audit verdict, 23 Dec 2026): a line whose pieces are decided (on a tax invoice, or left out whole on its
 * stock-out note) never changes place again; an Assign that would move one is refused, so it can reach no second note
 * or invoice. Every refusal carries its code (OS-24).
 */
@Injectable()
export class OrderShipsFromService {
	constructor(
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: AdminOrderRepository,
		@Inject(STOCK_MOVEMENT) private readonly stockSplit: Pick<StockMovementPort, 'locationStock'>,
		@Inject(LOCATION_REPOSITORY) private readonly locationRepo: Pick<LocationRepository, 'list'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: AuditLogRepository,
		private readonly stock: OrderStock,
		private readonly routing: OrderRoutingService,
		private readonly locations: LocationsService,
		@Optional()
		@Inject(TransfersService)
		private readonly transfers: Pick<TransfersService, 'request'> | null = null,
		/** OS-05: the order's issued tax invoices close their lines for Assign; last, as optional. */
		@Optional()
		@Inject(TAX_INVOICE_REPOSITORY)
		private readonly invoices: Pick<TaxInvoiceRepository, 'listForOrder'> | null = null,
		/** The pictures of the lines by their photos; the app always wires it: a missing provider stops the start. */
		@Inject(OrderPictures) private readonly pictures: Pick<OrderPictures, 'today'> | null = null,
	) {}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		return order;
	}

	async view(orderId: string, principal: AuthenticatedPrincipal | undefined): Promise<ShipsFromView> {
		const stored = await this.order(orderId);
		const order = (await this.pictures?.today(stored)) ?? stored;
		const [all, scope, settings] = await Promise.all([
			this.locationRepo.list(),
			this.locations.scope(principal),
			this.routing.get(),
		]);
		const shipping = all.filter(
			(l) => l.active && l.warehouse && l.shipsOnline && (scope.all || scope.ids.includes(l.id)),
		);
		const home = defaultStockLocation(all);
		const lines: ViewLine[] = [];
		for (const line of order.lines) {
			if (line.madeToOrder || line.role === 'bundle') continue;
			lines.push({
				lineId: orderLineKey(line),
				sku: line.sku,
				title: line.title['en'] ?? Object.values(line.title)[0] ?? line.sku,
				quantity: line.quantity,
				variantId: await this.stock.variantIdOf(line),
				at: line.held ? (lineFrom(order, line) ?? home) : null,
			});
		}
		// This order's own kept pieces are free for itself: add them back where each line keeps them.
		const own = new Map<string, number>();
		for (const line of lines)
			if (line.at)
				own.set(`${line.at}|${line.variantId}`, (own.get(`${line.at}|${line.variantId}`) ?? 0) + line.quantity);
		const split = (await this.stockSplit.locationStock(lines.map((l) => l.variantId))).map((row) => {
			const mine = own.get(`${row.locationId}|${row.variantId}`) ?? 0;
			return mine ? { ...row, reserved: Math.max(0, row.reserved - mine) } : row;
		});
		const freeAt = (variantId: string, locationId: string) => {
			const row = split.find((s) => s.variantId === variantId && s.locationId === locationId);
			return row ? Math.max(0, row.onHand - row.held - row.reserved) : 0;
		};
		const routed = routeOrder(
			{
				lines: await this.stock.routingLines(order),
				stock: split,
				shippingLocationIds: shipping.map((l) => l.id),
				defaultLocationId: home,
				nearLocationIds: await this.stock.nearOf(order, shipping),
			},
			settings,
		);
		const ids = shipping.map((l) => l.id);
		return {
			orderId: order.id,
			revision: order.revision,
			current: order.shipsFromLocationId ?? null,
			split: placesOf(order).length > 1,
			splitByHand: order.history.some((entry) => entry.kind === 'shipsFrom' && entry.detail['split'] === true),
			open: !CLOSED.includes(order.status),
			locations: shipping.map((l) => ({ id: l.id, name: l.name, shortCode: l.shortCode })),
			lines: lines.map((line) => {
				const own = order.lines.find((l) => orderLineKey(l) === line.lineId) as Order['lines'][number];
				return {
					lineId: line.lineId,
					sku: line.sku,
					title: line.title,
					// The order line's own picture, looked up with the order at this request (nothing copied).
					imageUrl: own.imageUrl ?? null,
					quantity: line.quantity,
					free: Object.fromEntries(ids.map((id) => [id, freeAt(line.variantId, id)])),
					goesFrom: lineFrom(order, own),
				};
			}),
			candidates: routed.candidates,
			suggestion: routed.suggestion,
			afterTransfer:
				routed.candidates[0] && routed.candidates[0].has < routed.candidates[0].of
					? afterTransferPlan(lines, freeAt, ids, routed.candidates[0].locationId)
					: null,
		};
	}

	/** The plan a write asks for: one place, a split (each stocked line's place), or none (Not assigned). */
	private planOf(order: Order, write: ShipsFromWrite): RoutingPlan | null {
		if (!write.lines) return write.locationId ? { places: [write.locationId], lines: {} } : null;
		const stocked = order.lines.filter((l) => !l.madeToOrder && l.role !== 'bundle').map(orderLineKey);
		if (stocked.some((key) => !write.lines?.[key]))
			throw new BadRequestException(accountsRefusal('ships_from_line_missing'));
		const lines = Object.fromEntries(stocked.map((key) => [key, write.lines?.[key] as string]));
		const counts = new Map<string, number>();
		for (const place of Object.values(lines)) counts.set(place, (counts.get(place) ?? 0) + 1);
		// The main place (first parcel) is the one with the most lines; a tie keeps the first line's.
		const places = [...counts.keys()].sort((a, b) => (counts.get(b) as number) - (counts.get(a) as number));
		return { places, lines };
	}

	/** M1 Assign: the Administrator any place; others only between the places they work at. */
	async assign(
		orderId: string,
		write: ShipsFromWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<Order> {
		const order = await this.order(orderId);
		if (CLOSED.includes(order.status)) throw new BadRequestException(accountsRefusal('ships_from_closed'));
		const plan = this.planOf(order, write);
		const scope = await this.locations.scope(principal);
		const reachable = (id: string) => scope.all || scope.ids.includes(id);
		if (![...placesOf(order), ...(plan?.places ?? [])].every(reachable))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const all = await this.locationRepo.list();
		const named = (id: string) => all.find((l) => l.id === id);
		if (plan?.places.some((id) => !named(id)?.active || !named(id)?.warehouse))
			throw new BadRequestException(accountsRefusal('location_cannot_ship'));
		const next = withPlan(order, plan);
		// OS-05: a decided line stays where it was invoiced or left out. The order's revision guards this read: the
		// invoice step saves the order too, so an invoice made meanwhile refuses the save below.
		const invoiced = invoicedPieces((await this.invoices?.listForOrder(order.id)) ?? []);
		const moved = order.lines.find((line, index) => {
			const after = next.lines[index] as Order['lines'][number];
			return lineDecided(line, invoiced) && lineFrom(order, line) !== lineFrom(next, after);
		});
		if (moved)
			throw new ConflictException(
				codedRefusal(
					'ships_from_line_invoiced',
					`${moved.sku} is already on a tax invoice or left out, so it stays where it is`,
					'lines',
					{ sku: moved.sku },
				),
			);
		const asks = write.afterTransfer ? await this.asksFor(order, write, principal) : [];
		const route = (o: Order) =>
			JSON.stringify([o.shipsFromLocationId ?? null, o.lines.map((l) => l.fromLocationId ?? null)]);
		if (route(order) === route(next) && !asks.length) return order;
		// Copied place names, kept as written on purpose: the history says where it went from and to on that day, even
		// if a place is renamed later.
		const before = this.placeWords(order, all);
		const after = this.placeWords(next, all);
		const at = new Date().toISOString();
		const actor = { id: principal?.userId ?? null, name: null };
		const held = order.lines.filter((line) => line.held);
		const saved: Order = {
			...next,
			history: [
				...order.history,
				historyEntry(actor, at, 'shipsFrom', {
					from: before || null,
					to: after || null,
					comment: write.reason || null,
					detail: { split: placesOf(next).length > 1, afterTransfer: asks.length > 0 },
				}),
			],
		};
		try {
			return await this.tx.withTransaction(async (context) => {
				// The held pieces move with the order: released where they were kept, kept again where each line goes.
				await this.stock.release(order, held, actor.id, context, at);
				await this.stock.reserve(saved, held, actor.id, context, at);
				const result = await this.orders.update(saved, write.revision, context, metaOf(saved));
				await this.audit.append(
					{
						id: `aud_${randomUUID()}`,
						actorUserId: actor.id,
						targetUserId: null,
						audience: 'admin',
						action: 'order.ships_from',
						entityType: 'order',
						entityId: order.id,
						severity: 'info',
						retentionTier: 'financial_security',
						diffs: [
							{
								field: 'shipsFromLocationId',
								before: order.shipsFromLocationId ?? null,
								after: next.shipsFromLocationId ?? null,
							},
							{ field: 'places', before: before || null, after: after || null },
						],
						metadata: { orderNumber: order.orderNumber, reason: write.reason },
						requestId: null,
						ipHash: null,
						userAgentHash: null,
						createdAt: at,
					},
					context,
				);
				// With the move: the transfer requests for its missing pieces (each its own record, named by the order). One
				// that is refused leaves the order where it was.
				for (const ask of asks)
					await (this.transfers as Pick<TransfersService, 'request'>).request(ask, principal);
				return result;
			});
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('order_changed'));
			throw error;
		}
	}

	/** The transfer requests "after a transfer" makes: one per place that sends, its pieces for this order. */
	private async asksFor(order: Order, write: ShipsFromWrite, principal: AuthenticatedPrincipal | undefined) {
		if (!this.transfers || !principal?.permissions?.includes('transfer.create'))
			throw new ForbiddenException(accountsRefusal('transfer_not_allowed'));
		const plan = (await this.view(order.id, principal)).afterTransfer;
		if (!plan || plan.locationId !== write.locationId)
			throw new BadRequestException(accountsRefusal('after_transfer_not_possible'));
		const variants = new Map<string, string>();
		for (const line of order.lines) variants.set(orderLineKey(line), await this.stock.variantIdOf(line));
		const byPlace = new Map<string, { variantId: string; quantity: number }[]>();
		for (const ask of plan.asks)
			byPlace.set(ask.fromLocationId, [
				...(byPlace.get(ask.fromLocationId) ?? []),
				{ variantId: variants.get(ask.lineId) as string, quantity: ask.quantity },
			]);
		return [...byPlace].map(([fromLocationId, lines]) => ({
			fromLocationId,
			toLocationId: plan.locationId,
			lines,
			neededBy: null,
			forOrderId: order.id,
			note: `Order ${order.orderNumber}`,
		}));
	}

	/** "Barasat warehouse" or "Barasat warehouse + Madhyamgram shop" (main place first); empty while Not assigned. */
	private placeWords(order: Order, all: readonly Location[]): string {
		return placesOf(order)
			.map((id) => all.find((l) => l.id === id)?.name ?? id)
			.join(' + ');
	}
}
