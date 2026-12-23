import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import type {
	HoldReason,
	Order,
	OrderLinePieceOutcome,
	StockOutInvoiceWrite,
	StockOutNote,
	StockOutReason,
	TaxInvoice,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	cantGoStock,
	istDay,
	noteOutcomes,
	noteReady,
	StaleRevisionError,
	type StockHoldRepository,
	type StockMovementPort,
	type StockOutNoteRepository,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AdminOrdersService, historyEntry, metaOf } from '../admin-orders/admin-orders.service';
import { OrderStock } from '../admin-orders/order-stock';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	ADMIN_ORDER_REPOSITORY,
	STOCK_HOLD_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_OUT_NOTE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { InvoicesService } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';

const REASON_WORDS: Record<StockOutReason, string> = {
	damaged: 'damaged or torn',
	stained: 'stained',
	missing: 'missing from the shelf',
	wrong_item: 'not the item ordered',
	other: 'other',
};
const HOLD: Record<ReturnType<typeof cantGoStock>, HoldReason> = {
	hold_damaged: 'damaged',
	hold_check: 'quality_check',
	remove_missing: 'missing',
};

/**
 * "Make the tax invoice" (Order to Invoice brief, picture 2, approved 2026-12-22): a checked stock-out note becomes its
 * place's one tax invoice, for the good pieces only, in one transaction. The good pieces leave stock now ("sold, waiting
 * to ship"), costed from the oldest layers; a piece that can't go is let go of by the order and held where it is
 * (damaged, missing, or for a check); a swapped piece's bad twin is held and the line still sends its count. Each line
 * records what became of its pieces, the History says so, and once every place is invoiced the order is Packed and money
 * paid for left-out pieces is held for the buyer (it stays their advance in the books).
 *
 * What is held is the order money rule's figure (OS-01, OS-08, NA-31; audit verdict, 23 Dec 2026): the left-out pieces
 * at what was paid for them, never more than the order still holds above its worth after its refunds, credit notes and
 * disputes. A gift card bought on the order and its delivery are not held money, and "paid less invoiced" is never used.
 */
@Injectable()
export class NoteInvoiceService {
	constructor(
		@Inject(STOCK_OUT_NOTE_REPOSITORY) private readonly notes: StockOutNoteRepository,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(STOCK_MOVEMENT) private readonly stock: Pick<StockMovementPort, 'move'>,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: Pick<StockHoldRepository, 'save'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly orderStock: OrderStock,
		private readonly invoices: InvoicesService,
		private readonly locations: LocationsService,
		/** Held money is the order money rule's own figure (OS-01, OS-08); last. */
		@Inject(AdminOrdersService) private readonly money: Pick<AdminOrdersService, 'moneyOf' | 'summary'>,
	) {}

	/** A piece that can't go, held where it is with its reason (counted in stock until released or written off). */
	private async hold(
		note: StockOutNote,
		line: Order['lines'][number],
		variantId: string,
		piece: { quantity: number; reason: StockOutReason; comment: string },
		actorId: string | null,
		at: string,
		context: TransactionContext,
	): Promise<void> {
		const reason = HOLD[cantGoStock(piece.reason)];
		const words = `${REASON_WORDS[piece.reason]}${piece.comment ? `: ${piece.comment}` : ''} · ${note.number}`;
		await this.stock.move(
			{
				variantId,
				productId: line.productId,
				quantityDelta: 0,
				heldDelta: piece.quantity,
				reservedDelta: 0,
				source: 'hold',
				reasonCode: null,
				note: `Stock-out note ${note.number}`,
				referenceType: 'stockOutNote',
				referenceId: note.id,
				referenceNumber: note.number,
				actorUserId: actorId,
				approverUserId: null,
				at,
				locationId: note.locationId,
			},
			context,
		);
		await this.holds.save(
			{
				id: `hold_${randomUUID()}`,
				variantId,
				productId: line.productId,
				quantity: piece.quantity,
				reason,
				note: words,
				since: at,
				byId: actorId,
				status: 'open',
				closedAt: null,
				closedBy: null,
				entryId: null,
				locationId: note.locationId,
			},
			context,
		);
	}

	async invoice(
		orderId: string,
		noteId: string,
		write: StockOutInvoiceWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ invoice: TaxInvoice; order: Order }> {
		const note = await this.notes.get(noteId);
		if (!note || note.orderId !== orderId) throw new NotFoundException('stock_out_note_not_found');
		if (note.status !== 'open') throw new BadRequestException('stock_out_note_closed');
		if (write.revision !== note.revision) throw new ConflictException('stock_out_note_changed');
		if (!noteReady(note.rows)) throw new BadRequestException('stock_out_note_not_checked');
		const scope = await this.locations.scope(principal);
		if (!scope.all && !scope.ids.includes(note.locationId)) throw new ForbiddenException('location_out_of_scope');
		const order = await this.orders.findById(orderId);
		if (!order) throw new NotFoundException('order_not_found');
		if (order.addresses?.invoice.needed)
			throw new BadRequestException(accountsRefusal('invoice_problem:invoice_address_needed'));
		const outcomes = noteOutcomes(note.rows);
		if (!outcomes.some((o) => o.invoiced > 0)) throw new BadRequestException('stock_out_nothing_to_invoice');
		const at = now.toISOString();
		const actorId = principal?.userId ?? null;
		const lineOf = (lineId: string) => order.lines.find((l) => l.lineId === lineId) as Order['lines'][number];
		const variantOf = (lineId: string) => note.rows.find((r) => r.lineId === lineId)?.variantId as string;
		const photos = new Map(note.rows.map((r) => [r.rowId, r.photoAssetIds]));
		try {
			return await this.tx.withTransaction(async (context) => {
				for (const outcome of outcomes) {
					const line = lineOf(outcome.lineId);
					// A left-out piece: the order lets go of it, then it is held where it is (or as missing).
					for (const piece of outcome.leftOut) {
						await this.orderStock.release(
							order,
							[{ ...line, quantity: piece.quantity }],
							actorId,
							context,
							at,
						);
						await this.hold(note, line, variantOf(line.lineId as string), piece, actorId, at, context);
					}
					// A swapped piece: another of the same goes, so the bad one is held from the place's free stock.
					for (const piece of outcome.swapped)
						await this.hold(note, line, variantOf(line.lineId as string), piece, actorId, at, context);
				}
				// The good pieces leave stock now, on the invoice's day: sold, waiting to ship.
				const selling = outcomes
					.filter((o) => o.invoiced > 0)
					.map((o) => ({ ...lineOf(o.lineId), quantity: o.invoiced }));
				const costs = await this.orderStock.sell(order, selling, actorId, context, at, istDay(now));
				const record = (piece: { quantity: number; reason: StockOutReason; comment: string; rowId: string }) =>
					({
						quantity: piece.quantity,
						reason: piece.reason,
						comment: piece.comment,
						photoAssetIds: photos.get(piece.rowId) as string[],
						noteNumber: note.number,
						at,
						by: actorId,
						replacedByOrderNumber: null,
					}) satisfies OrderLinePieceOutcome;
				const lines = order.lines.map((line) => {
					const outcome = outcomes.find((o) => o.lineId === line.lineId);
					if (!outcome) return line;
					return {
						...line,
						// Nothing of this line is kept for the order any more: sold, or let go of.
						held: false,
						unitCostINR: costs.get(line.lineId as string) ?? line.unitCostINR ?? null,
						...(outcome.leftOut.length
							? { leftOut: [...(line.leftOut ?? []), ...outcome.leftOut.map(record)] }
							: {}),
						...(outcome.swapped.length
							? { swapped: [...(line.swapped ?? []), ...outcome.swapped.map(record)] }
							: {}),
					};
				});
				const invoice = await this.invoices.issueFromNote(
					{ ...order, lines },
					{
						locationId: note.locationId,
						quantities: new Map(outcomes.filter((o) => o.invoiced > 0).map((o) => [o.lineId, o.invoiced])),
					},
					actorId,
					at,
					context,
				);
				await this.notes.save(
					{ ...note, status: 'invoiced', invoiceId: invoice.id, updatedAt: at },
					note.revision,
					context,
				);
				const stillOpen = (await this.notes.forOrder(order.id, context)).some(
					(n) => n.id !== note.id && n.status === 'open',
				);
				// The order as the invoice leaves it (its left-out pieces on its lines), read by the rule in this transaction.
				const heldINR = stillOpen ? 0 : (await this.money.moneyOf({ ...order, lines })).money.heldINR;
				const actor = { id: actorId, name: null };
				const checks = outcomes.flatMap((o) => [
					...o.leftOut.map((p) =>
						historyEntry(actor, at, 'pieceCheck', {
							comment: p.comment || null,
							detail: {
								lineId: o.lineId,
								quantity: p.quantity,
								reason: p.reason,
								outcome: 'leave_out',
								note: note.number,
							},
						}),
					),
					...o.swapped.map((p) =>
						historyEntry(actor, at, 'pieceCheck', {
							comment: p.comment || null,
							detail: {
								lineId: o.lineId,
								quantity: p.quantity,
								reason: p.reason,
								outcome: 'swap',
								note: note.number,
							},
						}),
					),
				]);
				const status: Order['status'] = stillOpen ? 'processing' : 'packed';
				const next: Order = {
					...order,
					lines,
					status,
					statusTimeline:
						status === order.status ? order.statusTimeline : [...order.statusTimeline, { status, at }],
					history: [
						...order.history,
						...checks,
						historyEntry(actor, at, 'invoice', {
							to: invoice.number,
							detail: {
								totalINR: invoice.totalINR,
								note: note.number,
								leftINR: heldINR,
							},
						}),
						...(status === order.status
							? []
							: [historyEntry(actor, at, 'status', { from: order.status, to: status })]),
					],
					// Copied value: the held amount follows the rule in every later transaction that moves the order's money
					// (AdminOrdersService.summaryOf); here it is the rule's figure at the invoice.
					...(heldINR > 0
						? { moneyLeft: { amountINR: heldINR, since: at, choice: write.moneyLeft, settledAt: null } }
						: {}),
				};
				// The order's summary follows its left-out pieces and held money in this same transaction.
				const summed: Order = { ...next, ...(await this.money.summary(next, now)) };
				const saved = await this.orders.update(summed, order.revision, context, metaOf(summed));
				return { invoice, order: saved };
			});
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException('order_changed');
			if ((error as Error).message === 'stock_out_note_changed')
				throw new ConflictException('stock_out_note_changed');
			throw error;
		}
	}
}
