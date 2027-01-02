import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type {
	Order,
	OrderLinePieceOutcome,
	StockOutCloseWrite,
	StockOutInvoiceWrite,
	StockOutNote,
	StockOutReason,
	TaxInvoice,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	disputeHoldReason,
	invoicedPieces,
	istDay,
	type LineOutcome,
	noteOutcomes,
	noteReady,
	promoCarryingPaise,
	promoLeftPaise,
	promoMeasure,
	promoShareOf,
	StaleRevisionError,
	type StockOutNoteRepository,
	swapsShort,
	type StockMovementPort,
	type TransactionContext,
	type TransactionManagerPort,
	undecidedLines,
} from '@saha-textile/core-domain';

import { AdminOrdersService, historyEntry, metaOf } from '../admin-orders/admin-orders.service';
import { OrderStock } from '../admin-orders/order-stock';
import { PieceHolds } from '../admin-orders/piece-holds';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { GiftCardsService } from '../gift-cards/gift-cards.service';
import {
	ADMIN_ORDER_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_OUT_NOTE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { paidNow } from '../documents/payment-line';
import { AccountHoldService } from '../invoicing/account-hold.service';
import { InvoicesService } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';

/** The statuses in which a place's note can still be decided: paid and not yet sent. */
const DECIDABLE: readonly Order['status'][] = ['placed', 'processing', 'packed'];

/**
 * A checked stock-out note is decided (Order to Invoice brief, picture 2, approved 2026-12-22; audit verdict of
 * 23 Dec 2026), in one transaction, one of two ways:
 *
 * - "Make the tax invoice": the note becomes its place's one tax invoice, for the good pieces only. The good pieces
 *   leave stock now ("sold, waiting to ship"), costed from the oldest layers; a made-to-order piece marked Good is
 *   billed with them and moves no stock (OS-02).
 * - "Close the note: nothing can go" (OS-06): every piece at the place failed, so the note is closed with no invoice
 *   and the order goes on with its other places.
 *
 * Either way a piece that can't go is let go of by the order and held where it is (damaged, missing, or for a check); a
 * swapped piece's bad twin is held from the place's own free stock, which must still hold a spare (OS-12). Each line
 * records what became of its pieces, the History says so, the promotional gift card share of the left-out pieces goes
 * back to its cards (OS-18), and an order on account stops holding credit for them (OS-09). Once no note is open, an
 * order with a tax invoice is Packed and the money paid for left-out pieces is held for the buyer: the order money
 * rule's own figure (OS-01, OS-08), never "paid less invoiced". An order none of whose pieces can go stays as it is,
 * with nothing held: it is cancelled with Cancel and refund, which gives everything back.
 *
 * Right with two copies and a double press: the note is saved over its revision and the order over its own, inside the
 * one transaction with the stock moves, the invoice's number and its posting; the order and its invoices are read
 * inside it, and a line already on an invoice is refused there and by the database's own key (OS-05).
 */
@Injectable()
export class NoteInvoiceService {
	constructor(
		@Inject(STOCK_OUT_NOTE_REPOSITORY) private readonly notes: StockOutNoteRepository,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(STOCK_MOVEMENT) private readonly stock: Pick<StockMovementPort, 'locationStock'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly orderStock: OrderStock,
		private readonly pieceHolds: PieceHolds,
		private readonly invoices: InvoicesService,
		private readonly locations: LocationsService,
		/** Held money is the order money rule's own figure (OS-01, OS-08). */
		@Inject(AdminOrdersService) private readonly money: Pick<AdminOrdersService, 'moneyOf' | 'summary'>,
		private readonly accountHold: AccountHoldService,
		/** OS-18: the promotional share of pieces left out goes back to its cards in this step; last, as optional. */
		@Optional()
		@Inject(GiftCardsService)
		private readonly giftCards: Pick<GiftCardsService, 'givePromoBack'> | null = null,
	) {}

	/** "Make the tax invoice": the note's good pieces on its place's tax invoice. */
	async invoice(
		orderId: string,
		noteId: string,
		write: StockOutInvoiceWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ invoice: TaxInvoice; order: Order }> {
		const done = await this.decide(orderId, noteId, write.revision, 'invoice', write.moneyLeft, principal, now);
		return { invoice: done.invoice as TaxInvoice, order: done.order };
	}

	/**
	 * OS-06: "Close the note: nothing can go". `nothingToSend`: no place of the order has a piece that can go, so the
	 * order is to be cancelled with Cancel and refund (the pieces are already held as marked).
	 */
	async close(
		orderId: string,
		noteId: string,
		write: StockOutCloseWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ order: Order; nothingToSend: boolean }> {
		const done = await this.decide(orderId, noteId, write.revision, 'close', 'hold', principal, now);
		return { order: done.order, nothingToSend: done.nothingToSend };
	}

	/** OS-12: every swap still has a free spare of the same item at the note's place, read where the caller stands. */
	private async refuseSwapsShort(note: StockOutNote, order: Order): Promise<void> {
		const swaps = note.rows.filter((row) => row.check === 'cant_go' && row.outcome === 'swap');
		if (!swaps.length) return;
		const made = swaps.find((row) => order.lines.find((line) => line.lineId === row.lineId)?.madeToOrder);
		if (made) throw new BadRequestException(accountsRefusal('stock_out_swap_made_to_order'));
		const split = await this.stock.locationStock([...new Set(swaps.map((row) => row.variantId))]);
		const [short] = swapsShort(note.rows, (variantId) => {
			const at = split.find((row) => row.variantId === variantId && row.locationId === note.locationId);
			return at ? at.onHand - at.held - at.reserved : 0;
		});
		if (short) throw new ConflictException(accountsRefusal('stock_out_swap_no_spare'));
	}

	/** OS-18: the promotional gift card share of this note's left-out pieces goes back to its cards now. */
	private async promoBack(
		order: Order,
		note: StockOutNote,
		outcomes: readonly LineOutcome[],
		actorId: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<Pick<Order, 'giftCardDiscounts' | 'promoBacks'>> {
		const pieces = outcomes.flatMap((outcome) =>
			outcome.leftOut.map((piece) => ({ lineId: outcome.lineId, quantity: piece.quantity })),
		);
		const leftPaise = promoLeftPaise(order.giftCardDiscounts);
		if (!this.giftCards || !pieces.length || leftPaise <= 0) return {};
		// Measured on the lines as they stand before this note's pieces are recorded as left out.
		const { valuePaise } = promoMeasure(order.lines, pieces);
		const sharePaise = promoShareOf({ leftPaise, carryingPaise: promoCarryingPaise(order), valuePaise });
		if (sharePaise <= 0) return {};
		// Copied values: the draws' `refundedINR` and `promoBacks` on the order follow the lots made in this same
		// transaction; the key (order and note) stops a second run.
		const given = await this.giftCards.givePromoBack(
			order,
			sharePaise,
			{ key: `order:${order.id}:promo:left:${note.id}`, reason: 'pieces_left_out', by: actorId, valuePaise },
			context,
			now,
		);
		return { giftCardDiscounts: given.draws, promoBacks: [...(order.promoBacks ?? []), ...given.backs] };
	}

	private async decide(
		orderId: string,
		noteId: string,
		revision: number,
		how: 'invoice' | 'close',
		moneyLeft: StockOutInvoiceWrite['moneyLeft'],
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<{ invoice: TaxInvoice | null; order: Order; nothingToSend: boolean }> {
		const note = await this.notes.get(noteId);
		if (!note || note.orderId !== orderId) throw new NotFoundException(accountsRefusal('stock_out_note_not_found'));
		if (note.status !== 'open') throw new BadRequestException(accountsRefusal('stock_out_note_closed'));
		if (revision !== note.revision) throw new ConflictException(accountsRefusal('stock_out_note_changed'));
		if (!noteReady(note.rows)) throw new BadRequestException(accountsRefusal('stock_out_note_not_checked'));
		const scope = await this.locations.scope(principal);
		if (!scope.all && !scope.ids.includes(note.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const outcomes = noteOutcomes(note.rows);
		const anyGood = outcomes.some((o) => o.invoiced > 0);
		if (how === 'invoice' && !anyGood)
			throw new BadRequestException(accountsRefusal('stock_out_nothing_to_invoice'));
		if (how === 'close' && anyGood)
			throw new BadRequestException(accountsRefusal('stock_out_note_has_good_pieces'));
		const at = now.toISOString();
		const actorId = principal?.userId ?? null;
		const photos = new Map(note.rows.map((r) => [r.rowId, r.photoAssetIds]));
		try {
			return await this.tx.withTransaction(async (context) => {
				// Read inside the transaction; saved over this revision at the end, so nothing read here can be stale.
				const order = await this.orders.findById(orderId);
				if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
				// OS-05: only an order that is paid and not yet sent; never one already shipped, delivered or cancelled.
				if (!DECIDABLE.includes(order.status))
					throw new ConflictException(accountsRefusal('stock_out_order_not_open'));
				// A-46: no tax invoice, no debt and nothing packed while a payment dispute holds the order.
				if (disputeHoldReason(order)) throw new ConflictException(accountsRefusal('order_held_by_dispute'));
				if (how === 'invoice' && order.addresses?.invoice.needed)
					throw new BadRequestException(accountsRefusal('invoice_problem:invoice_address_needed'));
				const lineOf = (lineId: string) => order.lines.find((l) => l.lineId === lineId);
				if (outcomes.some((o) => !lineOf(o.lineId)))
					throw new ConflictException(accountsRefusal('stock_out_note_changed'));
				await this.refuseSwapsShort(note, order);
				// The pieces that can't go: let go of and held where they are; swapped pieces' bad twins held from the
				// place's free stock.
				await this.pieceHolds.settle(order, note, actorId, at, context);
				// The good pieces leave stock now, on the invoice's day: sold, waiting to ship.
				const selling = outcomes
					.filter((o) => o.invoiced > 0)
					.map((o) => ({ ...(lineOf(o.lineId) as Order['lines'][number]), quantity: o.invoiced }));
				const costs = selling.length
					? await this.orderStock.sell(order, selling, actorId, context, at, istDay(now))
					: new Map<string, number>();
				// Copied values: what became of each piece is kept on its line with the note's number, the reason and
				// the photos as marked, as issued on purpose (the record of that day's check).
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
				const promo = await this.promoBack(order, note, outcomes, actorId, now, context);
				const lines = order.lines.map((line) => {
					const outcome = outcomes.find((o) => o.lineId === line.lineId);
					if (!outcome) return line;
					return {
						...line,
						// Nothing of this line is kept for the order any more: sold, or let go of.
						held: false,
						// Copied value: the cost the invoice books for the piece, kept as issued on purpose (a credit
						// note brings the piece back at this cost).
						unitCostINR: costs.get(line.lineId as string) ?? line.unitCostINR ?? null,
						...(outcome.leftOut.length
							? { leftOut: [...(line.leftOut ?? []), ...outcome.leftOut.map(record)] }
							: {}),
						...(outcome.swapped.length
							? { swapped: [...(line.swapped ?? []), ...outcome.swapped.map(record)] }
							: {}),
					};
				});
				const decided: Order = { ...order, ...promo, lines };
				const invoice =
					how === 'invoice'
						? await this.invoices.issueFromNote(
								decided,
								{
									locationId: note.locationId,
									quantities: new Map(
										outcomes.filter((o) => o.invoiced > 0).map((o) => [o.lineId, o.invoiced]),
									),
									// With the pieces left out of it, so what the order owes is what it asks from now on.
									paid: async () => paidNow(decided, await this.money.moneyOf(decided)),
								},
								actorId,
								at,
								context,
							)
						: null;
				await this.notes.save(
					invoice
						? { ...note, status: 'invoiced', invoiceId: invoice.id, updatedAt: at }
						: { ...note, status: 'closed', updatedAt: at },
					note.revision,
					context,
				);
				const stillOpen = (await this.notes.forOrder(order.id, context)).some(
					(n) => n.id !== note.id && n.status === 'open',
				);
				const listed = (await this.invoices.listForOrder(order.id)).filter((i) => i.status === 'issued');
				// With this step's own invoice, whether or not the read lists it yet.
				const issued = invoice && !listed.some((i) => i.id === invoice.id) ? [...listed, invoice] : listed;
				// Every piece decided and nothing on any invoice: no place has anything to send.
				const nothingToSend = !stillOpen && !issued.length;
				// OS-09: nothing more will be invoiced for an order on account, so it holds no more credit.
				if (!invoice && !stillOpen && !undecidedLines(decided, invoicedPieces(issued)).length)
					await this.accountHold.letGo(decided, 'pieces_left_out', actorId, at, context);
				// The order as this step leaves it (its left-out pieces on its lines), read by the rule in this transaction.
				const heldINR = stillOpen || nothingToSend ? 0 : (await this.money.moneyOf(decided)).money.heldINR;
				const actor = { id: actorId, name: null };
				const check = (o: LineOutcome, p: LineOutcome['leftOut'][number], outcome: 'leave_out' | 'swap') =>
					historyEntry(actor, at, 'pieceCheck', {
						comment: p.comment || null,
						detail: {
							lineId: o.lineId,
							quantity: p.quantity,
							reason: p.reason,
							outcome,
							note: note.number,
						},
					});
				const checks = outcomes.flatMap((o) => [
					...o.leftOut.map((p) => check(o, p, 'leave_out')),
					...o.swapped.map((p) => check(o, p, 'swap')),
				]);
				// Another place is still checking: the order is being processed (never moved back from Packed). Every
				// place decided and a tax invoice made: Packed. Nothing to send anywhere: it stays as it is.
				const status: Order['status'] = stillOpen
					? order.status === 'placed'
						? 'processing'
						: order.status
					: issued.length
						? 'packed'
						: order.status;
				const next: Order = {
					...decided,
					status,
					statusTimeline:
						status === order.status ? order.statusTimeline : [...order.statusTimeline, { status, at }],
					history: [
						...order.history,
						...checks,
						invoice
							? historyEntry(actor, at, 'invoice', {
									to: invoice.number,
									detail: { totalINR: invoice.totalINR, note: note.number, leftINR: heldINR },
								})
							: historyEntry(actor, at, 'pieceCheck', {
									detail: { note: note.number, closed: true, nothingToSend, leftINR: heldINR },
								}),
						...(status === order.status
							? []
							: [historyEntry(actor, at, 'status', { from: order.status, to: status })]),
					],
					// Copied value: the held amount follows the rule in every later transaction that moves the order's money
					// (AdminOrdersService.summaryOf); here it is the rule's figure at this step.
					...(heldINR > 0 && !(order.moneyLeft && !order.moneyLeft.settledAt)
						? { moneyLeft: { amountINR: heldINR, since: at, choice: moneyLeft, settledAt: null } }
						: {}),
				};
				// The order's summary follows its left-out pieces and held money in this same transaction.
				const summed: Order = { ...next, ...(await this.money.summary(next, now)) };
				const saved = await this.orders.update(summed, order.revision, context, metaOf(summed));
				return { invoice, order: saved, nothingToSend };
			});
		} catch (error) {
			if (error instanceof StaleRevisionError) throw new ConflictException(accountsRefusal('order_changed'));
			if ((error as Error).message === 'stock_out_note_changed')
				throw new ConflictException(accountsRefusal('stock_out_note_changed'));
			throw error;
		}
	}
}
