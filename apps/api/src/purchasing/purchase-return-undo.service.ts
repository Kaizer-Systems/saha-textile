import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	PurchaseEntry,
	PurchaseReturn,
	PurchaseReturnUndoChecks,
	PurchaseReturnUndoWrite,
} from '@saha-textile/contracts';
import {
	type InventoryCostLayerRepository,
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	type SearchOutboxRepository,
	type StockHoldRepository,
	type StockMovementPort,
	type StockReadRepository,
	type TransactionContext,
	booksClosedProblem,
	describeUnits,
	entryPaymentStatus,
	formatRupees,
	istDay,
	returnsCredit,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import {
	INVENTORY_COST_LAYER_REPOSITORY,
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SEARCH_OUTBOX,
	STOCK_HOLD_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
} from '../infra/tokens';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { PurchaseLocations } from './purchase-locations';
import { PurchasingSupport, missing, refuse } from './purchasing-support';

/** Whether sending moved stock: goods that were in stock, not pieces kept out at the goods check (as on sending). */
const movedStock = (doc: Pick<PurchaseReturn, 'kind' | 'origin'>): boolean =>
	doc.kind === 'return_goods' && doc.origin !== 'goods_check';

type Layer = Awaited<ReturnType<StockReadRepository['layersForEntry']>>[number];

/** The layers a return's line left: one row for each, with how much of the line it gave. */
type LineLayers = Array<{ layer: Layer; quantity: number }>;

/**
 * B7-ED5 (brief "Refunds, fees and draft entries", round 7; owner, 22 Dec 2026: "build all three as drawn, each undo
 * and its entry's lock together"): a sent purchase return with nothing settled, cancelled. "The goods never left"
 * (today): the pieces go back onto the cost layer they left from, held again if they came from a hold. "Goods sent back
 * by the supplier" (the day they arrived): an inward move and a layer at the same cost, dated that day, at the place
 * they arrived. Either way the debit note's entry is reversed under its own key, its input tax claimed again, the
 * entry's supplier credit worked out again without it, and the debit note and challan keep their numbers, marked
 * cancelled. Every refusal the pop-up shows is made here too.
 */
@Injectable()
export class PurchaseReturnUndoService {
	constructor(
		@Inject(PURCHASE_RETURN_REPOSITORY)
		private readonly returns: Pick<PurchaseReturnRepository, 'findById' | 'save' | 'forEntry'>,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: Pick<PurchaseEntryRepository, 'findById' | 'save'>,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: Pick<StockReadRepository, 'layersForEntry'>,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: Pick<StockHoldRepository, 'findById' | 'save'>,
		@Inject(STOCK_MOVEMENT) private readonly movement: Pick<StockMovementPort, 'move'>,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY)
		private readonly layers: Pick<InventoryCostLayerRepository, 'releaseFifo' | 'createLayer'>,
		@Inject(PurchasingSupport) private readonly support: PurchasingSupport,
		@Inject(PurchaseLocations) private readonly places: Pick<PurchaseLocations, 'place'>,
		@Inject(LedgerService)
		private readonly ledger: Pick<LedgerService, 'reverseForDocument' | 'dayOpenFor' | 'voucherByKey'>,
		@Optional() @Inject(SEARCH_OUTBOX) private readonly searchOutbox: SearchOutboxRepository | null = null,
	) {}

	private async load(id: string): Promise<PurchaseReturn> {
		const doc = await this.returns.findById(id);
		if (!doc) throw missing('Purchase return');
		return doc;
	}

	/**
	 * The layers each line left from, for a return that moved stock: the ones it kept when it was sent, or, on a return
	 * sent before they were kept, the one layer its entry made for the line. A line whose layers aren't all there is
	 * left out.
	 */
	private async layerOf(doc: PurchaseReturn): Promise<Map<string, LineLayers>> {
		if (!movedStock(doc)) return new Map();
		const rows = await this.stock.layersForEntry(doc.purchaseEntryId);
		const out = new Map<string, LineLayers>();
		for (const line of doc.lines) {
			const own = rows.find(
				(row) => row.entryLineId === line.entryLineId && row.sourceType === 'purchase_invoice',
			);
			const parts = line.drawn ?? (own ? [{ layerId: own.id, quantity: line.quantity }] : []);
			const found = parts.flatMap((part) => {
				const layer = rows.find((row) => row.id === part.layerId);
				return layer ? [{ layer, quantity: part.quantity }] : [];
			});
			if (found.length && found.length === parts.length) out.set(line.lineId, found);
		}
		return out;
	}

	/** The pop-up's checks for the day the books would date the undo. */
	async checks(
		id: string,
		on: string | undefined,
		/** A-22: the person asking may post into a month closed for staff, so "Books for <day>" is answered for them. */
		mayPost = false,
	): Promise<PurchaseReturnUndoChecks> {
		const doc = await this.load(id);
		const [entry, layers] = await Promise.all([this.entries.findById(doc.purchaseEntryId), this.layerOf(doc)]);
		return this.checksFor(doc, entry, layers, on ?? this.support.today(), mayPost);
	}

	private async checksFor(
		doc: PurchaseReturn,
		entry: PurchaseEntry | null,
		layers: Map<string, LineLayers>,
		on: string,
		mayPost = false,
	): Promise<PurchaseReturnUndoChecks> {
		const voucher = await this.ledger.voucherByKey(`purchaseReturn:${doc.id}`);
		const settings = await this.support.settings();
		// The registration the debit note's entry posted under; a filed GSTR-3B or CMP-08 for the month locks it.
		const registration = voucher?.lines[0]?.gstRegistrationId ?? null;
		const booksOpen =
			!booksClosedProblem([on], settings.booksClosedUpTo) &&
			(await this.ledger.dayOpenFor(on, 'purchaseReturn', registration, mayPost));
		const settled = doc.status === 'settled' || doc.settledINR > 0 || doc.settlements.length > 0;
		const layerFound = !movedStock(doc) || doc.lines.every((line) => layers.has(line.lineId));
		return {
			on,
			sentOn: istDay(new Date(doc.sentAt ?? doc.updatedAt)),
			settled,
			booksOpen,
			layerFound,
			entry: voucher?.number ?? null,
			itcClaimable: entry?.itcClaimable ?? true,
			allowed: doc.status === 'sent' && !settled && booksOpen && layerFound,
		};
	}

	/** B7-ED5: cancel the return, as the pop-up asked. */
	async undo(
		id: string,
		write: PurchaseReturnUndoWrite,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<PurchaseReturn> {
		const actor = principal?.userId ?? null;
		const doc = await this.load(id);
		if (doc.status !== 'sent')
			throw refuse(
				'purchase_return_undo_not_sent',
				doc.status === 'cancelled'
					? 'This return is already cancelled.'
					: 'Only a sent return can be cancelled.',
			);
		const today = this.support.today();
		const on = write.how === 'never_left' ? today : write.on;
		if (!on) throw refuse('purchase_return_undo_date_needed', 'Pick the day the goods arrived back.', 'on');
		const sentOn = istDay(new Date(doc.sentAt ?? doc.updatedAt));
		if (on < sentOn || on > today)
			throw refuse(
				'purchase_return_undo_date_range',
				'The day they arrived back is from the day they were sent up to today.',
				'on',
			);
		const entry = await this.entries.findById(doc.purchaseEntryId);
		if (!entry) throw missing('Purchase entry');
		const layers = await this.layerOf(doc);
		const checks = await this.checksFor(doc, entry, layers, on, mayPostWhenClosed(principal));
		if (checks.settled)
			throw refuse(
				'purchase_return_undo_settled',
				'Something is already settled on this debit note (their credit note, a refund, a later bill or a write-off), so it can’t be cancelled.',
			);
		if (!checks.booksOpen)
			throw refuse(
				'purchase_return_undo_books_locked',
				'The books for that day are closed for purchases or stock.',
			);
		if (write.how === 'never_left' && !checks.layerFound)
			throw refuse(
				'purchase_return_undo_layer_gone',
				'The cost layer these pieces left from is no longer there, so they can’t go back onto it.',
			);
		// Goods that came back arrive at one of the business's locations that holds stock, in the person's reach.
		const arrivedAt =
			write.how === 'came_back' && movedStock(doc)
				? (await this.places.place(write.locationId ?? doc.locationId ?? '', principal ?? null, 'locationId'))
						.id
				: (doc.locationId ?? null);
		const name = await this.support.nameOf(actor);
		const now = new Date().toISOString();
		const saved = await this.support.guardStale(() =>
			this.support.inTransaction(async (context) => {
				if (movedStock(doc)) await this.stockBack(doc, write.how, on, arrivedAt, layers, actor, now, context);
				const voucher = await this.ledger.voucherByKey(`purchaseReturn:${doc.id}`, context);
				const reversal = voucher
					? await this.ledger.reverseForDocument(
							voucher.id,
							{ date: on, reason: write.reason, idempotencyKey: `purchaseReturn:${doc.id}:cancel` },
							context,
							actor,
							mayPostWhenClosed(principal),
						)
					: null;
				const next: PurchaseReturn = {
					...doc,
					status: 'cancelled',
					cancellation: {
						how: write.how,
						on,
						locationId: arrivedAt,
						courier: write.how === 'came_back' ? write.courier : '',
						reason: write.reason,
						at: now,
						by: actor,
						// Kept as on this day on purpose: a cancelled debit note keeps the name of who cancelled it.
						byName: name,
						voucherId: reversal?.id ?? null,
						voucherNumber: reversal?.number ?? null,
					},
					updatedAt: now,
					updatedBy: actor,
				};
				const version = await this.returns.save(next, write.version, context);
				// The entry's supplier credit follows in the same transaction: a cancelled return takes nothing off.
				const fresh = (await this.entries.findById(entry.id, context)) as PurchaseEntry;
				const all = (await this.returns.forEntry(entry.id)).map((row) => (row.id === doc.id ? next : row));
				const credited: PurchaseEntry = {
					...fresh,
					creditedINR: returnsCredit(all),
					updatedAt: now,
				};
				credited.paymentStatus = entryPaymentStatus(credited);
				await this.entries.save(credited, fresh.version, context);
				const units = describeUnits(doc.lines.map((line) => ({ units: line.quantity, soldBy: line.soldBy })));
				await this.support.record(
					{
						actor,
						action: write.how === 'never_left' ? 'purchase.return.cancel' : 'purchase.return.came_back',
						entityType: 'purchase_return',
						entityId: doc.id,
						text: `${name} ${write.how === 'never_left' ? 'cancelled' : 'recorded the goods sent back by the supplier on'} ${doc.number}: ${write.reason}${movedStock(doc) ? ` Stock +${units}.` : ''}${reversal ? ` ${reversal.number} reversed its entry.` : ''} ${formatRupees(doc.totalINR)} no longer taken off ${doc.purchaseEntryNumber ?? 'the bill'}.`,
						facts: { how: write.how, on, voucherNumber: reversal?.number ?? null },
					},
					context,
				);
				return { ...next, version };
			}),
		);
		if (movedStock(doc)) {
			await this.searchOutbox
				?.request([...new Set(doc.lines.map((line) => line.productId))], new Date())
				.catch(() => undefined);
		}
		return saved;
	}

	/**
	 * The pieces back. Never left: onto the layers each left from, at the place it left, held again when it came from a
	 * hold. Came back: in at the place they arrived, on a layer at the same cost dated the day they arrived, which keeps
	 * the entry and line they were bought on, so they can go back to the supplier another time.
	 */
	private async stockBack(
		doc: PurchaseReturn,
		how: PurchaseReturnUndoWrite['how'],
		on: string,
		arrivedAt: string | null,
		layers: Map<string, LineLayers>,
		actor: string | null,
		now: string,
		context: TransactionContext,
	): Promise<void> {
		const hold = how === 'never_left' && doc.holdId ? await this.holds.findById(doc.holdId) : null;
		// Sending took the pieces out of the hold: all it held when that closed it, else just this return's.
		const closed = hold?.status === 'returned';
		let closedLeft = closed ? (hold as NonNullable<typeof hold>).quantity : 0;
		for (const line of doc.lines) {
			// Never left needs every layer still there (refused before this); came back only takes its age from them.
			const left = layers.get(line.lineId) ?? [];
			if (how === 'never_left')
				await this.layers.releaseFifo(
					{
						variantId: line.variantId,
						allocations: left.map(({ layer, quantity }) => ({ layerId: layer.id, quantity })),
						on,
					},
					context,
				);
			else
				await this.layers.createLayer(
					{
						id: `layer_${randomUUID()}`,
						variantId: line.variantId,
						// Copied from the return, which never leaves its entry; the entry's own lines never change.
						purchaseInvoiceId: doc.purchaseEntryId,
						entryLineId: line.entryLineId,
						sourceType: 'return_restock',
						sourceLineId: null,
						sourceNumber: doc.number,
						unitCostINR: left[0]?.layer.unitCostINR ?? line.unitCostINR,
						quantityReceived: line.quantity,
						quantityRemaining: line.quantity,
						receivedAt: left[0]?.layer.receivedAt ?? `${on}T00:00:00.000Z`,
						createdAt: now,
						locationId: arrivedAt,
						inputTaxRatePct: line.gstRatePct,
					},
					context,
					on,
				);
			let toHold = 0;
			if (hold?.variantId === line.variantId) {
				toHold = closed ? Math.min(closedLeft, line.quantity) : line.quantity;
				closedLeft -= closed ? toHold : 0;
			}
			await this.movement.move(
				{
					variantId: line.variantId,
					productId: line.productId,
					quantityDelta: line.quantity,
					heldDelta: toHold,
					source: 'purchase_return',
					reasonCode: how === 'never_left' ? 'purchase_return_cancelled' : 'purchase_return_came_back',
					note: null,
					referenceType: 'purchase_return',
					referenceId: doc.id,
					referenceNumber: doc.number,
					actorUserId: actor,
					approverUserId: null,
					at: now,
					on,
					// Back where they left from, or where they arrived.
					locationId: how === 'never_left' ? doc.locationId : arrivedAt,
				},
				context,
			);
		}
		if (hold) {
			const back = doc.lines
				.filter((line) => line.variantId === hold.variantId)
				.reduce((sum, line) => sum + line.quantity, 0);
			await this.holds.save(
				closed
					? { ...hold, status: 'open', closedAt: null, closedBy: null }
					: { ...hold, quantity: hold.quantity + back },
				context,
			);
		}
	}
}
