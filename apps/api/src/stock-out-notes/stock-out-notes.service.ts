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
	type LocationRepository,
	noteCounts,
	noteLines,
	noteOutcomes,
	noteReady,
	noteRows,
	partOfLine,
	placesOf,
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
import { LocationsService } from '../locations/locations.service';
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
	) {}

	/** A staff member's name as the order page shows it; an unknown or removed account has none. */
	private async nameOf(id: string | null): Promise<string | null> {
		if (!id || !this.adminUsers) return null;
		const user = await this.adminUsers.findById(id).catch(() => null);
		return user?.displayName?.trim() || user?.username?.trim() || user?.email?.split('@')[0] || null;
	}

	private async order(id: string): Promise<Order> {
		const order = await this.orders.findById(id);
		if (!order) throw new NotFoundException('order_not_found');
		return order;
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
	private async rowsFor(order: Order, locationId: string, kept: readonly StockOutRow[]): Promise<StockOutRow[]> {
		const lines = noteLines(order, locationId);
		const metre = await this.metreLines(lines);
		const rows: StockOutRow[] = [];
		for (const row of noteRows(lines, (line) => metre.has(line.productId))) {
			const line = lines.find((l) => l.lineId === row.lineId) as Order['lines'][number];
			const before = kept.find((k) => k.rowId === row.rowId && k.quantity === row.quantity);
			rows.push(
				before ?? {
					...row,
					variantId: await this.orderStock.variantIdOf(line),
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
		for (const note of notes.filter((n) => n.status === 'open')) {
			const rows = places.includes(note.locationId) ? await this.rowsFor(order, note.locationId, note.rows) : [];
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
			const has = notes.some((n) => n.locationId === place && n.status !== 'cancelled');
			if (has) continue;
			const rows = await this.rowsFor(order, place, []);
			if (!rows.length) continue;
			await this.tx
				.withTransaction(async (context) => {
					const number = await this.numbers.issue('stockOutNote', { date: now }, context);
					await this.repo.insert(
						{
							id: `sn_${randomUUID()}`,
							number,
							orderId: order.id,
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
		const notes = (await this.sync(orderId, principal?.userId ?? null)).filter((n) => n.status !== 'cancelled');
		if (!notes.length) return [];
		const order = await this.order(orderId);
		const all = await this.locationRepo.list();
		const variants = [...new Set(notes.flatMap((n) => n.rows.map((r) => r.variantId)))];
		const split = await this.stock.locationStock(variants);
		const free = (variantId: string, locationId: string) => {
			const row = split.find((s) => s.variantId === variantId && s.locationId === locationId);
			return row ? Math.max(0, row.onHand - row.held - row.reserved) : 0;
		};
		const earlier = (await this.invoices.listForOrder(order.id)).filter((i) => i.status === 'issued');
		const earlierINR = earlier.reduce((sum, i) => sum + i.totalINR, 0);
		const paidINR = Math.max(0, (order.balance?.paidINR ?? 0) - (order.balance?.refundedINR ?? 0));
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
			const totalINR = Math.round(piecesPaise / 100 + deliveryINR);
			const last = !notes.some((n) => n.id !== note.id && n.status === 'open');
			previews.set(note.id, {
				piecesINR: piecesPaise / 100,
				deliveryINR,
				totalINR,
				paidINR,
				leftINR: last ? Math.round((paidINR - earlierINR - totalINR) * 100) / 100 : null,
				invoiceNumber: await this.invoices.nextNumber(note.locationId),
			});
		}
		const closed = { piecesINR: 0, deliveryINR: 0, totalINR: 0, paidINR, leftINR: null, invoiceNumber: null };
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
		return notes.map((note) => ({
			...note,
			preview: previews.get(note.id) ?? closed,
			lastCheck: lastChecks.get(note.id) ?? null,
			locationName: all.find((l) => l.id === note.locationId)?.name ?? note.locationId,
			rows: note.rows.map((row) => {
				const line = order.lines.find((l) => l.lineId === row.lineId);
				return {
					...row,
					title: line ? titleOf(line) : row.lineId,
					sku: line?.sku ?? '',
					imageUrl: line?.imageUrl ?? null,
					unitPriceINR: line?.unitPriceINR ?? 0,
					amountINR: line ? partOfLine(line, row.quantity) : 0,
					spare: free(row.variantId, note.locationId),
				};
			}),
			ready: noteReady(note.rows),
			counts: noteCounts(note.rows),
		}));
	}

	/** An open note of this order at a place the person works at. */
	private async openNote(orderId: string, noteId: string, principal: AuthenticatedPrincipal | undefined) {
		const note = await this.repo.get(noteId);
		if (!note || note.orderId !== orderId) throw new NotFoundException('stock_out_note_not_found');
		if (note.status !== 'open') throw new BadRequestException('stock_out_note_closed');
		const scope = await this.locations.scope(principal);
		if (!scope.all && !scope.ids.includes(note.locationId)) throw new ForbiddenException('location_out_of_scope');
		return note;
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
		if (!row) throw new NotFoundException('stock_out_row_not_found');
		if (write.revision !== note.revision) throw new ConflictException('stock_out_note_changed');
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
		await this.started(note, principal, now);
		try {
			return await this.repo.save(
				{ ...note, rows: note.rows.map((r) => (r.rowId === rowId ? next : r)), updatedAt: now.toISOString() },
				note.revision,
			);
		} catch (error) {
			if ((error as Error).message === 'stock_out_note_changed')
				throw new ConflictException('stock_out_note_changed');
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
		const note = await this.repo.get(noteId);
		if (!note || note.orderId !== orderId) throw new NotFoundException('stock_out_note_not_found');
		const order = await this.order(orderId);
		const all = await this.locationRepo.list();
		const seller = await this.formats.sellerOf({ doc: 'stockOutNote', id: note.id, locationId: note.locationId });
		const pdf = await this.formats.renderActive(
			'stockOutNote',
			stockOutNoteData(order, note, all.find((l) => l.id === note.locationId)?.name ?? '', seller),
		);
		if (note.status === 'open' && !note.printedAt) {
			await this.started(note, principal, now);
			await this.repo
				.save(
					{
						...note,
						printedAt: now.toISOString(),
						printedBy: principal?.userId ?? null,
						updatedAt: now.toISOString(),
					},
					note.revision,
				)
				// Printed twice at once: the first print's time stands.
				.catch((error: unknown) => {
					if ((error as Error).message !== 'stock_out_note_changed') throw error;
				});
		}
		return { number: note.number, pdf };
	}
}
