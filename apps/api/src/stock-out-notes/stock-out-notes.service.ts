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
import {
	type Order,
	StatusChangeWrite,
	type StockOutNote,
	type StockOutNoteView,
	type StockOutRow,
	type StockOutRowWrite,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	type AdminUserRepository,
	disputeHoldReason,
	invoicedPieces,
	type LocationRepository,
	noteCounts,
	noteHeldAs,
	noteLines,
	noteNothingToInvoice,
	noteOutcomes,
	noteReady,
	noteRows,
	invoicesBefore,
	partOfLine,
	runningTotalPaise,
	placesOf,
	roundMoney,
	swapsShort,
	type ProductRepository,
	type StockMovementPort,
	type StockOutNoteRepository,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { AdminOrdersService } from '../admin-orders/admin-orders.service';
import { OrderStock } from '../admin-orders/order-stock';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { DocumentFormatsService } from '../documents/document-formats.service';
import {
	ADMIN_ORDER_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	LOCATION_REPOSITORY,
	PRODUCT_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_OUT_NOTE_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { InvoicesService, partOf } from '../invoicing/invoices.service';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { LocationsService } from '../locations/locations.service';
import { OrderPictures } from '../orders/order-pictures';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { stockOutNoteData } from './stock-out-note-print';

/** Orders whose pieces are checked on a note: paid and not yet packed (a counter sale never has one). */
const CHECKING: readonly Order['status'][] = ['placed', 'processing'];

const titleOf = (line: Order['lines'][number]) => line.title['en'] ?? Object.values(line.title)[0] ?? line.sku;

/**
 * The stock-out note (Order to Invoice brief, pictures 1, 7 and 21, approved 2026-12-22): one per order and place,
 * made when the order page first shows it for a paid order. Staff print it, take each piece off the shelf and mark it
 * Good or "Can't go" with a reason; the first print or mark moves a Placed order to Processing and its pieces to "being
 * checked". It follows the order: a place the order no longer goes from has its note cancelled, and lines added or
 * moved since get their rows, while every check already made stays. Changing it needs Order › Update, at a place the
 * person works at.
 *
 * Audit verdict, 23 Dec 2026. OS-02: a made-to-order or stitched line has its row too; unchecked it is "being made", and
 * it is marked Good when it is ready. OS-05: a line already on a tax invoice, or left out whole, is on no note again.
 * OS-12: "Send another one of the same" is refused unless the place holds a free spare. The pop-up's money figures are
 * the order money rule's (OS-01), never stored ones. Every refusal carries its code.
 */
@Injectable()
export class StockOutNotesService {
	constructor(
		@Inject(STOCK_OUT_NOTE_REPOSITORY) private readonly repo: StockOutNoteRepository,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(STOCK_MOVEMENT) private readonly stock: Pick<StockMovementPort, 'locationStock'>,
		@Inject(LOCATION_REPOSITORY) private readonly locationRepo: Pick<LocationRepository, 'list'>,
		@Inject(PRODUCT_REPOSITORY) private readonly products: Pick<ProductRepository, 'findById'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		private readonly orderStock: OrderStock,
		private readonly numbers: DocumentNumbersService,
		private readonly locations: LocationsService,
		private readonly formats: DocumentFormatsService,
		private readonly adminOrders: AdminOrdersService,
		private readonly invoices: InvoicesService,
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly adminUsers: Pick<AdminUserRepository, 'findById'> | null = null,
		/** The pictures of the rows by their photos; the app always wires it: a missing provider stops the start. */
		@Inject(OrderPictures) private readonly pictures: Pick<OrderPictures, 'today'> | null = null,
	) {}

	/** A staff member's name as the order page shows it; an unknown or removed account has none. */
	private async nameOf(id: string | null): Promise<string | null> {
		if (!id || !this.adminUsers) return null;
		const user = await this.adminUsers.findById(id).catch(() => null);
		return user?.displayName?.trim() || user?.username?.trim() || user?.email?.split('@')[0] || null;
	}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException(accountsRefusal('order_not_found'));
		return order;
	}

	/** The pieces of each line already on one of the order's issued tax invoices (OS-05). */
	private async invoiced(orderId: string): Promise<Map<string, number>> {
		return invoicedPieces(await this.invoices.listForOrder(orderId));
	}

	/** A metre line is one row (its whole cut): its product says how it is sold. */
	private async metreLines(lines: readonly Order['lines'][number][]): Promise<Set<string>> {
		const metre = new Set<string>();
		for (const id of new Set(lines.map((line) => line.productId))) {
			const product = await this.products.findById(id, 'admin');
			if (product?.soldBy === 'metre') metre.add(id);
		}
		return metre;
	}

	/** The rows a place's note should list now, with the checks already made kept by row id. */
	private async rowsFor(
		order: Order,
		locationId: string,
		kept: readonly StockOutRow[],
		invoiced: ReadonlyMap<string, number>,
	): Promise<StockOutRow[]> {
		const lines = noteLines(order, locationId, invoiced);
		const metre = await this.metreLines(lines);
		const rows: StockOutRow[] = [];
		for (const row of noteRows(lines, (line) => metre.has(line.productId))) {
			const line = lines.find((l) => l.lineId === row.lineId) as Order['lines'][number];
			const before = kept.find((k) => k.rowId === row.rowId && k.quantity === row.quantity);
			rows.push(
				before ?? {
					...row,
					// OS-02: a made-to-order piece keeps no stock; its row still names its item (the product's own id when
					// it has no variant to hold stock on).
					variantId: line.madeToOrder
						? await this.orderStock.variantIdOf(line).catch(() => line.variationId ?? line.productId)
						: await this.orderStock.variantIdOf(line),
					check: 'unchecked',
					reason: null,
					comment: '',
					photoAssetIds: [],
					outcome: null,
					checkedBy: null,
					checkedAt: null,
				},
			);
		}
		return rows;
	}

	/**
	 * The order's notes, brought in step with it first: a note for each place it goes from, a place it no longer goes
	 * from cancelled, rows following its lines. Made inside one transaction; a second copy making the same place's note
	 * at the same moment loses to the unique index and reads the first one's.
	 */
	async sync(orderId: string, actorId: string | null, now = new Date()): Promise<StockOutNote[]> {
		const order = await this.order(orderId);
		const notes = await this.repo.forOrder(order.id);
		if (!CHECKING.includes(order.status)) return notes;
		const places = placesOf(order);
		const at = now.toISOString();
		const invoiced = await this.invoiced(order.id);
		for (const note of notes.filter((n) => n.status === 'open')) {
			const rows = places.includes(note.locationId)
				? await this.rowsFor(order, note.locationId, note.rows, invoiced)
				: [];
			const same = JSON.stringify(rows) === JSON.stringify(note.rows);
			if (same) continue;
			const next: StockOutNote = rows.length
				? { ...note, rows, updatedAt: at }
				: { ...note, status: 'cancelled', updatedAt: at };
			await this.repo.save(next, note.revision).catch((error: unknown) => {
				if ((error as Error).message !== 'stock_out_note_changed') throw error;
			});
		}
		for (const place of places) {
			// A place whose earlier note is invoiced or closed gets a new one only for lines not decided yet (a line
			// moved to it since); its decided lines are on no note again.
			const has = notes.some((n) => n.locationId === place && n.status === 'open');
			if (has) continue;
			const rows = await this.rowsFor(order, place, [], invoiced);
			if (!rows.length) continue;
			await this.tx
				.withTransaction(async (context) => {
					const noteId = `sn_${randomUUID()}`;
					const number = await this.numbers.issue(
						'stockOutNote',
						{ date: now, holder: { kind: 'stockOutNote', id: noteId }, by: actorId },
						context,
					);
					await this.repo.insert(
						{
							id: noteId,
							number,
							orderId: order.id,
							// Copied value: the order's number, kept as issued on purpose (an order's number never changes).
							orderNumber: order.orderNumber,
							locationId: place,
							status: 'open',
							rows,
							printedAt: null,
							printedBy: null,
							invoiceId: null,
							createdAt: at,
							createdBy: actorId,
							updatedAt: at,
							revision: 0,
						},
						context,
					);
				})
				.catch((error: unknown) => {
					// Another copy made this place's note first; its number stays a gap (a stock-out note is not GST).
					if ((error as Error).message !== 'stock_out_note_exists') throw error;
				});
		}
		return this.repo.forOrder(order.id);
	}

	/** The order page's notes: each with its item details, free spare pieces for a swap, and its counts. */
	async list(orderId: string, principal: AuthenticatedPrincipal | undefined): Promise<StockOutNoteView[]> {
		const order = await this.order(orderId);
		// OS-23 and Users and Roles round 3: this is a read, and it stays one for a person who may only look. The
		// notes are made and brought in step (numbers are given, rows written) only when someone who works at one of
		// the order's locations opens it; anyone else reads the notes as they stand and makes nothing.
		const scope = await this.locations.scope(principal);
		const worksHere = scope.all || placesOf(order).some((id) => scope.ids.includes(id));
		const stored = await (worksHere ? this.sync(orderId, principal?.userId ?? null) : this.repo.forOrder(orderId));
		const notes = stored.filter((n) => n.status !== 'cancelled');
		if (!notes.length) return [];
		const all = await this.locationRepo.list();
		const variants = [...new Set(notes.flatMap((n) => n.rows.map((r) => r.variantId)))];
		const split = await this.stock.locationStock(variants);
		const free = (variantId: string, locationId: string) => {
			const row = split.find((s) => s.variantId === variantId && s.locationId === locationId);
			return row ? Math.max(0, row.onHand - row.held - row.reserved) : 0;
		};
		const earlier = (await this.invoices.listForOrder(order.id)).filter((i) => i.status === 'issued');
		// OS-01: what the buyer has paid and still has with us is the order money rule's figure, read now.
		const money = (await this.adminOrders.moneyOf(order)).money;
		const paidINR = roundMoney(Math.max(0, money.receivedINR - money.goneBackINR));
		const previews = new Map<string, StockOutNoteView['preview']>();
		for (const note of notes.filter((n) => n.status === 'open')) {
			// As the invoice will read it: each line's good pieces, less their coupon share, to the paisa.
			// A synced note's rows always name the order's lines.
			const piecesPaise = noteOutcomes(note.rows)
				.filter((outcome) => outcome.invoiced > 0)
				.reduce((sum, outcome) => {
					const line = order.lines.find((l) => l.lineId === outcome.lineId) as Order['lines'][number];
					const part = partOf(line, outcome.invoiced);
					return sum + Math.round(part.lineTotalINR * 100) - Math.round(part.couponINR * 100);
				}, 0);
			const deliveryINR = earlier.length ? 0 : (order.shipping?.chargeINR ?? 0);
			// As the invoice will come out if it is made now: rounded with the order's invoices already issued, for an
			// order under the whole-rupee rule.
			const totalINR =
				runningTotalPaise(
					piecesPaise + Math.round(deliveryINR * 100),
					invoicesBefore(order.wholeRupees ? earlier : []),
				) / 100;
			const last = !notes.some((n) => n.id !== note.id && n.status === 'open');
			previews.set(note.id, {
				piecesINR: piecesPaise / 100,
				deliveryINR,
				totalINR,
				paidINR,
				// What will be held once this note is decided: the rule's figure for the order with this note's left-out
				// pieces on its lines, exactly as "Make the tax invoice" will read it.
				leftINR: last ? (await this.adminOrders.moneyOf(this.asDecided(order, note))).money.heldINR : null,
				invoiceNumber: await this.invoices.nextNumber(note.locationId),
			});
		}
		const closed = { piecesINR: 0, deliveryINR: 0, totalINR: 0, paidINR, leftINR: null, invoiceNumber: null };
		// How each row's quantity is counted: pieces, or tenths of a metre for cloth sold by the metre.
		const metre = await this.metreLines(order.lines);
		const lastChecks = new Map<string, StockOutNoteView['lastCheck']>();
		for (const note of notes) {
			const latest = [...note.rows]
				.filter((row) => row.checkedAt)
				.sort((a, b) => (b.checkedAt as string).localeCompare(a.checkedAt as string))[0];
			lastChecks.set(
				note.id,
				latest ? { byName: await this.nameOf(latest.checkedBy), at: latest.checkedAt as string } : null,
			);
		}
		const shown = (await this.pictures?.today(order)) ?? order;
		return notes.map((note) => ({
			...note,
			// Users and Roles round 3: whether the reader works at this note's location (else they can only look).
			mine: scope.all || scope.ids.includes(note.locationId),
			// The can't-go pieces by what happens to their stock, counted by the rule (the screens keep no copy of it).
			preview: { ...(previews.get(note.id) ?? closed), heldAs: noteHeldAs(note.rows) },
			lastCheck: lastChecks.get(note.id) ?? null,
			locationName: all.find((l) => l.id === note.locationId)?.name ?? note.locationId,
			rows: note.rows.map((row) => {
				const line = shown.lines.find((l) => l.lineId === row.lineId);
				const madeToOrder = line?.madeToOrder ?? false;
				return {
					...row,
					title: line ? titleOf(line) : row.lineId,
					sku: line?.sku ?? '',
					imageUrl: line?.imageUrl ?? null,
					unit: line && metre.has(line.productId) ? ('metre' as const) : ('piece' as const),
					unitPriceINR: line?.unitPriceINR ?? 0,
					amountINR: line ? partOfLine(line, row.quantity) : 0,
					// OS-02: a made-to-order piece has no spare to send instead.
					spare: madeToOrder ? 0 : free(row.variantId, note.locationId),
					madeToOrder,
				};
			}),
			ready: noteReady(note.rows),
			nothingToInvoice: note.status === 'open' && noteNothingToInvoice(note.rows),
			counts: noteCounts(note.rows),
		}));
	}

	/**
	 * The order as a note would leave it once decided: each line with the note's left-out pieces added, for the rule's
	 * held figure in the pop-up's preview. Nothing is saved.
	 */
	private asDecided(order: Order, note: StockOutNote): Order {
		const outcomes = noteOutcomes(note.rows);
		return {
			...order,
			lines: order.lines.map((line) => {
				const out = outcomes.find((o) => o.lineId === line.lineId)?.leftOut ?? [];
				return out.length
					? {
							...line,
							leftOut: [
								...(line.leftOut ?? []),
								...out.map((piece) => ({
									quantity: piece.quantity,
									reason: piece.reason,
									comment: piece.comment,
									photoAssetIds: [],
									noteNumber: note.number,
									at: note.updatedAt,
									by: null,
									replacedByOrderNumber: null,
								})),
							],
						}
					: line;
			}),
		};
	}

	/** A note of this order, at a place the person works at (OS-10 and OS-23: every step on a note checks its place). */
	private async noteAt(orderId: string, noteId: string, principal: AuthenticatedPrincipal | undefined) {
		const note = await this.repo.get(noteId);
		if (!note || note.orderId !== orderId) throw new NotFoundException(accountsRefusal('stock_out_note_not_found'));
		const scope = await this.locations.scope(principal);
		if (!scope.all && !scope.ids.includes(note.locationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return note;
	}

	/** An open note of this order at a place the person works at. */
	private async openNote(orderId: string, noteId: string, principal: AuthenticatedPrincipal | undefined) {
		const note = await this.noteAt(orderId, noteId, principal);
		if (note.status !== 'open') throw new BadRequestException(accountsRefusal('stock_out_note_closed'));
		return note;
	}

	/**
	 * OS-12: "Send another one of the same" needs a free piece of the same item at the note's place for every piece
	 * swapped on it; a made-to-order piece has none. Checked when marked, and again inside the invoice's transaction.
	 */
	private async refuseSwapWithoutSpare(note: StockOutNote, rows: readonly StockOutRow[], row: StockOutRow) {
		const order = await this.order(note.orderId);
		if (order.lines.find((line) => line.lineId === row.lineId)?.madeToOrder)
			throw new BadRequestException(accountsRefusal('stock_out_swap_made_to_order'));
		const split = await this.stock.locationStock([row.variantId]);
		const at = split.find((s) => s.variantId === row.variantId && s.locationId === note.locationId);
		const free = at ? at.onHand - at.held - at.reserved : 0;
		if (swapsShort(rows, () => free).some((short) => short.variantId === row.variantId))
			throw new ConflictException(accountsRefusal('stock_out_swap_no_spare'));
	}

	/** The first print or mark: a Placed order becomes Processing (its pieces are being checked). */
	private async started(note: StockOutNote, principal: AuthenticatedPrincipal | undefined, now: Date) {
		const begun = !!note.printedAt || note.rows.some((row) => row.check !== 'unchecked');
		if (begun) return;
		const order = await this.order(note.orderId);
		if (order.status !== 'placed') return;
		await this.adminOrders
			.changeStatus(
				order.id,
				StatusChangeWrite.parse({ to: 'processing', revision: order.revision }),
				{ id: principal?.userId ?? null, name: null },
				now,
			)
			// The order changed meanwhile (someone moved it on): the mark still counts; the status is theirs.
			.catch((error: unknown) => {
				if (!(error instanceof ConflictException)) throw error;
			});
	}

	/** Marks one piece Good, "Can't go" (with its reason and what happens), or unmarks it. */
	async check(
		orderId: string,
		noteId: string,
		rowId: string,
		write: StockOutRowWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockOutNote> {
		const note = await this.openNote(orderId, noteId, principal);
		const row = note.rows.find((r) => r.rowId === rowId);
		if (!row) throw new NotFoundException(accountsRefusal('stock_out_row_not_found'));
		if (write.revision !== note.revision) throw new ConflictException(accountsRefusal('stock_out_note_changed'));
		// A-46: nothing is made ready while a payment dispute holds the order. The invoice step asks again as it saves.
		if (disputeHoldReason(await this.order(orderId)))
			throw new ConflictException(accountsRefusal('order_held_by_dispute'));
		const cantGo = write.check === 'cant_go';
		const next: StockOutRow = {
			...row,
			check: write.check,
			reason: cantGo ? write.reason : null,
			comment: cantGo ? write.comment : '',
			photoAssetIds: cantGo ? write.photoAssetIds : [],
			outcome: cantGo ? (write.outcome ?? 'leave_out') : null,
			checkedBy: write.check === 'unchecked' ? null : (principal?.userId ?? null),
			checkedAt: write.check === 'unchecked' ? null : now.toISOString(),
		};
		const rows = note.rows.map((r) => (r.rowId === rowId ? next : r));
		if (next.outcome === 'swap') await this.refuseSwapWithoutSpare(note, rows, next);
		await this.started(note, principal, now);
		try {
			return await this.repo.save({ ...note, rows, updatedAt: now.toISOString() }, note.revision);
		} catch (error) {
			if ((error as Error).message === 'stock_out_note_changed')
				throw new ConflictException(accountsRefusal('stock_out_note_changed'));
			throw error;
		}
	}

	/** The printed note (picture 21), marking it printed the first time. */
	async print(
		orderId: string,
		noteId: string,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<{ number: string; pdf: Uint8Array }> {
		// OS-23: a note is printed (and so started) only by someone who works at its place.
		const note = await this.noteAt(orderId, noteId, principal);
		const order = await this.order(orderId);
		const all = await this.locationRepo.list();
		const seller = await this.formats.sellerOf({
			doc: 'stockOutNote',
			id: note.id,
			locationId: note.locationId,
			issuedAt: note.createdAt,
		});
		const pdf = await this.formats.renderActive(
			'stockOutNote',
			stockOutNoteData(order, note, all.find((l) => l.id === note.locationId)?.name ?? '', seller),
		);
		if (note.status === 'open' && !note.printedAt) {
			await this.started(note, principal, now);
			await this.keepFirstPrint(note.id, principal?.userId ?? null, now.toISOString());
		}
		return { number: note.number, pdf };
	}

	/**
	 * Who printed an open note first, and when. The note is read here, after its paper is made: a piece marked in the
	 * meantime stays marked and the print is still kept. Printed twice at once, the first print stands.
	 */
	private async keepFirstPrint(noteId: string, by: string | null, at: string): Promise<void> {
		const note = await this.repo.get(noteId);
		if (note?.status !== 'open' || note.printedAt) return;
		try {
			await this.repo.save({ ...note, printedAt: at, printedBy: by, updatedAt: at }, note.revision);
		} catch (error) {
			if ((error as Error).message !== 'stock_out_note_changed') throw error;
			await this.keepFirstPrint(noteId, by, at);
		}
	}
}
