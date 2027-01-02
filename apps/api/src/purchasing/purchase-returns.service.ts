import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
	PurchaseEntry,
	PurchaseReturn,
	PurchaseReturnListQuery,
	PurchaseReturnListResponse,
	PurchaseReturnSend,
	PurchaseReturnSettle,
	PurchaseReturnUpdate,
	PurchaseReturnWrite,
	ReturnableLine,
	ReturnCreditNoteQuery,
	ReturnCreditNoteUse,
} from '@saha-textile/contracts';
import {
	type PurchaseEntryRepository,
	type PurchaseReturnRepository,
	roundMoney,
	type SearchOutboxRepository,
	type StockHoldRecord,
	type StockHoldRepository,
	type StockMovementPort,
	StockMovementRefusedError,
	type StockReadRepository,
	type SupplierRepository,
	type TransactionContext,
	computeReturnTotals,
	creditNoteShare,
	CreditNoteUsedMeanwhileError,
	describeUnits,
	drawEntryPieces,
	entryPaymentStatus,
	entryPiecesLeft,
	formatQuantity,
	formatRupees,
	freeToReturn,
	fromPaise,
	keepsCheckedLines,
	keptOutAtCheck,
	leavesPiecesFree,
	returnsCredit,
	returnCreditNoteKey,
	settlementOpen,
	supplierOnPaper,
	toPaise,
} from '@saha-textile/core-domain';

import {
	PURCHASE_ENTRY_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SEARCH_OUTBOX,
	STOCK_HOLD_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
	SUPPLIER_REPOSITORY,
} from '../infra/tokens';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { checkDay, type DayChecks } from '../date-rules/check-day';
import { DateRulesService } from '../date-rules/date-rules.service';
import { stamped } from '../date-rules/date-stamp';
import { sentBackFacts, supplierNoteFacts } from '../date-rules/records-books';
import { BooksPostingService } from '../ledger/books-posting';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { PurchaseLocations } from './purchase-locations';
import { PurchasingSupport, missing, refuse } from './purchasing-support';

/** How many times a settlement is run again when another return takes a share of the same credit note meanwhile. */
const NOTE_ATTEMPTS = 4;

const REASON_WORDS: Record<PurchaseReturn['reason'], string> = {
	damaged_on_arrival: 'damaged on arrival',
	wrong_item: 'wrong item',
	short_supplied: 'short supplied',
	quality_after_accepting: 'quality problem found after accepting',
	extra_sent: 'extra pieces sent',
	other: 'other',
};

const SETTLED_WORDS: Record<PurchaseReturnSettle['how'], string> = {
	credit_note: 'their credit note',
	refund: 'a refund',
	later_bill: 'taken off a later bill',
	written_off: 'written off (they refused)',
};

/** What one stock unit of an entry line cost (per piece, or per tenth of a metre). */
const lineUnitCost = (line: PurchaseEntry['lines'][number]): number =>
	line.soldBy === 'metre' ? (line.unitCostINR ?? 0) / 10 : (line.unitCostINR ?? 0);

/** Nothing of a variant at a location. */
const NONE = { onHand: 0, held: 0, reserved: 0 } as const;

/** Whether sending moves stock: goods that were in stock, not pieces kept out at the goods check. */
const movesStock = (doc: Pick<PurchaseReturn, 'kind' | 'origin'>): boolean =>
	doc.kind === 'return_goods' && doc.origin !== 'goods_check';

/** How many pieces a return's lines come to together. */
const piecesOf = (doc: Pick<PurchaseReturn, 'lines'>): number =>
	doc.lines.reduce((sum, line) => sum + line.quantity, 0);

const holdClosed = () => refuse('hold_closed', 'That hold is no longer open.', 'holdId');

const piecesMoved = () =>
	refuse('return_pieces_moved', 'Those pieces are no longer free to return. Reload to see what can go back now.');

/**
 * Purchase returns and their notes (r01–r04). A return always starts from a posted entry, so the
 * cost that comes off is that entry's own cost. The pieces leave from the location they are at now,
 * out of the cost layers that hold them there, whether the entry or a transfer brought them. Stock
 * leaves when the return is SENT; a short-supply claim and pieces kept out at the goods check never
 * move stock.
 */
@Injectable()
export class PurchaseReturnsService {
	constructor(
		@Inject(PURCHASE_RETURN_REPOSITORY) private readonly returns: PurchaseReturnRepository,
		@Inject(PURCHASE_ENTRY_REPOSITORY) private readonly entries: PurchaseEntryRepository,
		@Inject(STOCK_READ_REPOSITORY) private readonly stock: StockReadRepository,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: StockHoldRepository,
		@Inject(STOCK_MOVEMENT) private readonly movement: StockMovementPort,
		private readonly support: PurchasingSupport,
		private readonly books: BooksPostingService,
		/** Sent from (§1, 2026-12-07): the pieces leave one of the business's locations. */
		@Inject(PurchaseLocations) private readonly places: PurchaseLocations,
		/**
		 * Owner, 23 Dec 2026: "One DC series", then "Their own series". The challan takes the number transfers and
		 * parcels take; the return's own paper is the Purchase return note, in its own PR series.
		 */
		@Inject(DocumentNumbersService)
		private readonly documentNumbers: Pick<DocumentNumbersService, 'issue' | 'years'>,
		@Optional() @Inject(SEARCH_OUTBOX) private readonly searchOutbox: SearchOutboxRepository | null = null,
		/**
		 * C-04: the supplier as the return is sent, kept on it for its note and challan. Not optional to the API (a
		 * missing provider stops the start); only a service built by hand can lack it, and sending then refuses.
		 */
		@Inject(SUPPLIER_REPOSITORY) private readonly supplierStore: Pick<SupplierRepository, 'findById'> | null = null,
		/** The date rules: the day a return is settled, and the day on the supplier's credit note. */
		@Inject(DateRulesService) private readonly dates: DayChecks | null = null,
	) {}

	private get suppliers(): Pick<SupplierRepository, 'findById'> {
		if (!this.supplierStore) throw refuse('supplier_store_unavailable', 'Suppliers are not available.');
		return this.supplierStore;
	}

	private async load(id: string, context?: TransactionContext): Promise<PurchaseReturn> {
		const doc = await this.returns.findById(id, context);
		if (!doc) throw missing('Purchase return');
		return doc;
	}

	/**
	 * One DC series: the GST registration whose Delivery challan series numbers a return's challan, the one the
	 * location it is sent from falls under (none recorded: the default stock location); null with none (the counter
	 * of no registration). The return's own note is counted for the company and takes none.
	 */
	private async seriesOf(locationId: string | null): Promise<string | null> {
		const from = locationId ?? (await this.places.defaultId());
		return from ? this.places.registrationIdAt({ id: from }) : null;
	}

	/**
	 * Whether two locations fall under different GST registrations. The supplier's credit note goes to the GSTIN their
	 * bill was made out to, which took the input tax: pieces moved to another GSTIN go back there before they are returned.
	 */
	private async otherGstin(boughtAt: string | null, here: string | null): Promise<boolean> {
		if (!boughtAt || !here || boughtAt === here) return false;
		const [bought, now] = await Promise.all([
			this.places.registrationIdAt({ id: boughtAt }),
			this.places.registrationIdAt({ id: here }),
		]);
		return bought !== now;
	}

	private async postedEntry(id: string): Promise<PurchaseEntry> {
		const entry = await this.entries.findById(id);
		if (!entry) throw missing('Purchase entry');
		if (entry.status !== 'posted')
			throw refuse('entry_not_posted', 'A return starts from a posted purchase entry.', 'purchaseEntryId');
		return entry;
	}

	/** `reach`: the locations the reader works for, null for every location (V-19). */
	list(query: PurchaseReturnListQuery, reach: readonly string[] | null = null): Promise<PurchaseReturnListResponse> {
		return this.returns.list({ ...query, today: this.support.today(), reach });
	}

	get(id: string): Promise<PurchaseReturn> {
		return this.load(id);
	}

	/**
	 * r02/r03: per entry line, what was received, already returned, on hand, held and in orders,
	 * and the most that can go back now, with the reason when it is capped. §1: all of it at the
	 * location the return is sent from (`locationId`, else where the entry was received): a return
	 * can't send pieces that are elsewhere.
	 */
	async returnable(
		entryId: string,
		kind: PurchaseReturn['kind'],
		holdId: string | null,
		excludeReturnId: string | null,
		locationId: string | null = null,
	): Promise<Array<ReturnableLine & { capReason: string | null }>> {
		const entry = await this.postedEntry(entryId);
		const variantIds = entry.lines.map((line) => line.variantId);
		const [others, layers, facts, hold, split, home] = await Promise.all([
			// B7-ED5: a cancelled return's pieces are back, so they count as never returned or claimed; ones written off
			// stay claimed, or the same missing pieces could be claimed a second time.
			this.returns.forEntry(entryId).then((docs) => docs.filter((doc) => !leavesPiecesFree(doc))),
			this.stock.layersForEntry(entryId),
			this.stock.items(variantIds),
			holdId ? this.holds.findById(holdId) : Promise.resolve(null),
			this.movement.locationStock(variantIds),
			// Layers placed before locations count as the default stock location's (F4).
			this.places.defaultId(),
		]);
		if (holdId && (!hold || hold.status !== 'open')) throw holdClosed();
		// Held pieces leave from where they are held, everything else from where the entry took it in, unless chosen.
		const here = locationId ?? hold?.locationId ?? entry.locationId ?? home;
		const place = { here, home };
		const otherGstin = await this.otherGstin(entry.locationId ?? home, here);
		const placed = new Set(split.map((row) => row.variantId));
		// A variant not yet split by location (stock from before locations) counts as one whole.
		const atHere = (variantId: string) =>
			placed.has(variantId)
				? (split.find((row) => row.variantId === variantId && row.locationId === here) ?? NONE)
				: (facts.get(variantId) ?? NONE);
		return entry.lines
			.filter((line) => !hold || line.variantId === hold.variantId)
			.map((line) => {
				const fromStock = others.filter((doc) => doc.id !== excludeReturnId && movesStock(doc));
				const shortClaims = others.filter((doc) => doc.id !== excludeReturnId && doc.kind === 'short_supply');
				const sum = (docs: PurchaseReturn[]) =>
					docs
						.flatMap((doc) => doc.lines)
						.filter((row) => row.entryLineId === line.lineId)
						.reduce((total, row) => total + row.quantity, 0);
				// Audit F-10: the goods check's own return for this line's damaged pieces, still a draft or sent.
				const atCheck = (status: 'draft' | 'sent') =>
					others.filter(
						(doc) =>
							doc.id !== excludeReturnId &&
							doc.origin === 'goods_check' &&
							doc.kind === 'return_goods' &&
							!doc.writeOff &&
							(status === 'draft' ? doc.status === 'draft' : doc.status !== 'draft'),
					);
				const draftAtCheck = atCheck('draft').find((doc) =>
					doc.lines.some((row) => row.entryLineId === line.lineId),
				);
				const stock = atHere(line.variantId);
				const left = entryPiecesLeft(layers, line.lineId, place);
				const verdict = freeToReturn(
					{
						entryLineId: line.lineId,
						accepted: line.accepted ?? 0,
						missing: line.missing,
						returnedBefore: sum(fromStock),
						claimedShortBefore: sum(shortClaims),
						onHand: stock.onHand,
						held: stock.held,
						reserved: stock.reserved,
						layerRemaining: left.here,
						layerElsewhere: left.elsewhere,
						otherGstin,
						soldBy: line.soldBy,
					},
					kind,
					hold ? { quantity: hold.quantity, elsewhere: (hold.locationId ?? home) !== here } : null,
				);
				return {
					entryLineId: line.lineId,
					variantId: line.variantId,
					sku: line.sku,
					title: line.title,
					optionsLabel: line.optionsLabel,
					soldBy: line.soldBy,
					imageUrl: line.imageUrl,
					received: line.accepted ?? 0,
					returnedBefore: kind === 'short_supply' ? sum(shortClaims) : sum(fromStock),
					onHand: stock.onHand,
					held: stock.held,
					inOrders: stock.reserved,
					freeToReturn: verdict.max,
					unitCostINR: lineUnitCost(line),
					gstRatePct: line.gstRatePct,
					capReason: verdict.capReason,
					keptOutAtCheck: {
						draft: sum(atCheck('draft')),
						sent: sum(atCheck('sent')),
						draftReturnId: draftAtCheck?.id ?? null,
					},
				};
			});
	}

	/** The goods check's own returns for an entry. */
	private async checkReturnIds(entryId: string): Promise<string[]> {
		return (await this.returns.forEntry(entryId)).filter(keptOutAtCheck).map((doc) => doc.id);
	}

	private async build(
		write: PurchaseReturnWrite,
		existing: PurchaseReturn | null,
		actor: string | null,
		principal: AuthenticatedPrincipal | null,
	): Promise<PurchaseReturn> {
		const entry = await this.postedEntry(write.purchaseEntryId);
		if (write.kind === 'short_supply' && write.holdId) {
			throw refuse(
				'hold_not_for_claim',
				'A short-supply claim has no goods, so it cannot take held pieces.',
				'holdId',
			);
		}
		// §1 Sent from: as chosen, else the draft's, else where the entry was received (else the default location).
		const placeId = write.locationId ?? existing?.locationId ?? entry.locationId ?? (await this.places.defaultId());
		if (!placeId) throw refuse('sent_from_required', 'Pick where the pieces leave from.', 'locationId');
		const place = await this.places.place(placeId, principal, 'locationId');
		const capped = await this.returnable(entry.id, write.kind, write.holdId, existing?.id ?? null, place.id);
		const byLine = new Map(capped.map((row) => [row.entryLineId, row]));
		const entryLines = new Map(entry.lines.map((line) => [line.lineId, line]));
		const picked = write.lines.map((row) => {
			const line = entryLines.get(row.entryLineId);
			const cap = byLine.get(row.entryLineId);
			if (!line || !cap)
				throw refuse('line_not_on_entry', 'That line is not on the purchase entry.', row.entryLineId);
			if (row.quantity > cap.freeToReturn) {
				// r03: name why, and offer the smaller number.
				throw refuse(
					'return_capped',
					`Only ${formatQuantity(cap.freeToReturn, line.soldBy)} of ${line.sku} can go back. ${cap.capReason ?? ''}`.trim(),
					`${row.entryLineId}:${cap.freeToReturn}`,
					{ sku: line.sku, freeQty: cap.freeToReturn, soldBy: line.soldBy },
				);
			}
			return { row, line };
		});
		// Audit F-10: this return takes good pieces out of stock. When the goods check's own return for a picked line is
		// still a draft, the person may have meant that one, so they say they have seen it.
		if (existing?.origin !== 'goods_check' && write.reason === 'damaged_on_arrival') {
			const open = picked.flatMap(({ row, line }) => {
				const atCheck = byLine.get(row.entryLineId)?.keptOutAtCheck?.draftReturnId;
				return atCheck && !write.acceptedCheckReturnIds.includes(atCheck) ? [{ line, atCheck }] : [];
			})[0];
			if (open)
				throw refuse(
					'goods_check_return_open',
					`The goods check already made a return for the damaged pieces of ${open.line.sku}, and it is still a draft. This one takes more pieces out of stock. Say that you have seen it to go on.`,
					open.atCheck,
					{ sku: open.line.sku },
				);
		}
		const totals = computeReturnTotals(
			entry.taxType,
			picked.map(({ row, line }) => ({
				quantity: row.quantity,
				unitCostPerStockUnitINR: lineUnitCost(line),
				gstRatePct: line.gstRatePct,
			})),
		);
		const now = new Date().toISOString();
		return {
			id: existing?.id ?? `pr_${randomUUID()}`,
			number: null,
			kind: write.kind,
			status: 'draft',
			origin: existing?.origin ?? (write.holdId ? 'held' : 'manual'),
			purchaseEntryId: entry.id,
			purchaseEntryNumber: entry.number,
			supplierId: entry.supplierId,
			// A change of their details may have left the draft their new name, or the details from before it.
			supplierName: existing?.supplierName ?? entry.supplierName,
			...(existing?.supplierOnPaper ? { supplierOnPaper: existing.supplierOnPaper } : {}),
			locationId: place.id,
			taxType: entry.taxType,
			reason: write.kind === 'short_supply' ? 'short_supplied' : write.reason,
			noteToSupplier: write.noteToSupplier,
			photoAssetIds: write.photoAssetIds,
			lines: picked.map(({ row, line }, index) => ({
				// computeReturnTotals gives one row per picked line, in order.
				...Object.assign({ taxableINR: 0, taxINR: 0, totalINR: 0 }, totals.lines[index]),
				lineId: existing?.lines.find((old) => old.entryLineId === line.lineId)?.lineId ?? `prl_${randomUUID()}`,
				entryLineId: line.lineId,
				productId: line.productId,
				variantId: line.variantId,
				sku: line.sku,
				title: line.title,
				optionsLabel: line.optionsLabel,
				soldBy: line.soldBy,
				imageUrl: line.imageUrl,
				quantity: row.quantity,
				unitCostINR: lineUnitCost(line),
				gstRatePct: line.gstRatePct,
			})),
			taxableINR: totals.taxableINR,
			cgstINR: totals.cgstINR,
			sgstINR: totals.sgstINR,
			igstINR: totals.igstINR,
			totalINR: totals.totalINR,
			challanNumber: null,
			courier: null,
			docket: null,
			sentAt: null,
			sentBy: null,
			settlements: [],
			settledINR: 0,
			settledAt: null,
			settledBy: null,
			holdId: write.holdId,
			createdBy: existing?.createdBy ?? actor,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
			updatedBy: actor,
			version: existing?.version ?? 1,
		};
	}

	/** `principal`: the person choosing Sent from, checked against their reach; none for a step the system takes. */
	async create(
		write: PurchaseReturnWrite,
		actor: string | null,
		principal: AuthenticatedPrincipal | null = null,
	): Promise<PurchaseReturn> {
		const doc = await this.build(write, null, actor, principal);
		const by = await this.support.nameOf(actor);
		return this.support.adding(
			'purchaseReturn',
			async (context) => {
				const version = await this.returns.save(doc, null, context);
				await this.support.record(
					{
						actor,
						action: 'purchase.return.create',
						entityType: 'purchase_return',
						entityId: doc.id,
						text: `${by} made a ${doc.kind === 'short_supply' ? 'short-supply claim' : 'return'} draft for ${doc.supplierName} from ${doc.purchaseEntryNumber}: ${doc.lines.map((line) => `${formatQuantity(line.quantity, line.soldBy)} × ${line.sku}`).join(', ')}, ${formatRupees(doc.totalINR)}, reason ${REASON_WORDS[doc.reason]}.`,
					},
					context,
				);
				return { ...doc, version };
			},
			(made) => made,
		);
	}

	async update(
		id: string,
		write: PurchaseReturnUpdate,
		actor: string | null,
		principal: AuthenticatedPrincipal | null = null,
	): Promise<PurchaseReturn> {
		const existing = await this.load(id);
		if (existing.status !== 'draft') throw refuse('return_change_draft_only', 'Only a draft return can change.');
		if (existing.purchaseEntryId !== write.purchaseEntryId) {
			throw refuse('entry_fixed', 'A return stays on the entry it was made from.', 'purchaseEntryId');
		}
		const doc = keptOutAtCheck(existing)
			? this.checkedEdit(write, existing, actor)
			: await this.build(write, existing, actor, principal);
		const version = await this.support.guardStale(() => this.returns.save(doc, write.version));
		return { ...doc, version };
	}

	/**
	 * An edit of a draft the goods check made. Its lines are what the check kept out and its place is where it was done,
	 * so they stay: the bill put their cost in Stock in hand and only this return takes it out. The reason, the note and
	 * the photos can change.
	 */
	private checkedEdit(write: PurchaseReturnWrite, existing: PurchaseReturn, actor: string | null): PurchaseReturn {
		if (
			write.kind !== existing.kind ||
			(write.locationId && write.locationId !== existing.locationId) ||
			!keepsCheckedLines(existing, write.lines)
		)
			throw refuse(
				'goods_check_lines_fixed',
				'The goods check made this return, so its pieces and its location stay. Send it, or say that the supplier will not take them back.',
				'lines',
			);
		if (existing.kind === 'return_goods' && write.reason === 'short_supplied')
			throw refuse('return_pieces_arrived', 'These pieces arrived, so they are not short supplied.', 'reason');
		return {
			...existing,
			reason: existing.kind === 'short_supply' ? existing.reason : write.reason,
			noteToSupplier: write.noteToSupplier,
			photoAssetIds: write.photoAssetIds,
			updatedAt: new Date().toISOString(),
			updatedBy: actor,
		};
	}

	/** A draft and its line in the edit log go in one step; one sent or deleted meanwhile is refused. */
	async remove(id: string, actor: string | null): Promise<void> {
		const name = await this.support.nameOf(actor);
		await this.support.inTransaction(async (context) => {
			const doc = await this.load(id, context);
			if (doc.status !== 'draft') throw refuse('return_sent_stays', 'A sent return stays for the books.');
			if (keptOutAtCheck(doc))
				throw refuse(
					'goods_check_return_stays',
					'The goods check made this return for pieces kept out of stock, so it can’t be deleted. Send it, or say that the supplier will not take them back.',
				);
			await this.returns.remove(id, context);
			await this.support.record(
				{
					actor,
					action: 'purchase.return.delete',
					entityType: 'purchase_return',
					entityId: id,
					text: `${name} deleted a return draft for ${doc.supplierName} (${formatRupees(doc.totalINR)}).`,
				},
				context,
			);
		});
	}

	/**
	 * r04: sending gives the purchase return note its number (and a delivery challan when goods travel),
	 * takes the goods out of stock from the entry's own cost layer, and lowers what is owed on the
	 * bill. Idempotent per request key.
	 */
	async send(
		id: string,
		body: PurchaseReturnSend,
		actor: string | null,
		principal: AuthenticatedPrincipal | null = null,
	): Promise<PurchaseReturn> {
		const doc = await this.load(id);
		const claimed = (doc as PurchaseReturn & { sendRequestKey?: string | null }).sendRequestKey ?? null;
		if (doc.status !== 'draft') {
			if (claimed === body.requestKey) return doc;
			throw refuse('return_already_sent', 'This return is already sent.');
		}
		// The caps are checked again: stock may have sold since the draft was made.
		const entry = await this.postedEntry(doc.purchaseEntryId);
		// Pieces kept out at the goods check were never in stock, so stock does not cap them.
		const fresh =
			doc.origin === 'goods_check'
				? doc
				: await this.build(
						{
							purchaseEntryId: doc.purchaseEntryId,
							locationId: doc.locationId ?? null,
							kind: doc.kind,
							reason: doc.reason,
							noteToSupplier: doc.noteToSupplier,
							photoAssetIds: doc.photoAssetIds,
							lines: doc.lines.map((line) => ({
								entryLineId: line.entryLineId,
								quantity: line.quantity,
							})),
							holdId: doc.holdId,
							// Seen when the draft was saved (F-10): sending changes nothing in it.
							acceptedCheckReturnIds: await this.checkReturnIds(doc.purchaseEntryId),
						},
						doc,
						actor,
						principal,
					);
		const today = this.support.today();
		const layers = movesStock(doc) ? await this.stock.layersForEntry(doc.purchaseEntryId) : [];
		const place = { here: fresh.locationId, home: await this.places.defaultId() };
		const now = new Date().toISOString();
		// Owner, 23 Dec 2026 ("Their own series", numbering review N3): the return's own paper is the Purchase return
		// note, numbered in Settings › Document numbering's Purchase return note series (PR), which the company counts
		// in its books year like PO and PE. It is our commercial paper, not a GST debit note, so it no longer takes a
		// number of the Debit note series GSTR-1 lists. The register of issued numbers keeps each PR number once. Returns
		// sent before keep their DN number and their Debit note print.
		// "One DC series": the challan's number comes from the Delivery challan series of the GST registration the return
		// is sent under (counter DC@<registration>), the one order parcels and stock transfers take.
		const series = await this.seriesOf(fresh.locationId);
		// Both are numbered on the day the return is sent.
		const holder = { kind: 'purchaseReturn', id: doc.id };

		return this.support
			.guardStale(() =>
				this.support.inTransaction(async (context) => {
					if ((await this.returns.claimSendKey(body.requestKey, doc.id, context)) === 'seen') {
						throw refuse('send_in_progress', 'This return is being sent already. Reload in a moment.');
					}
					const number = await this.documentNumbers.issue(
						'purchaseReturnNote',
						{ date: today, holder, by: actor },
						context,
					);
					const challanNumber =
						doc.kind === 'return_goods'
							? await this.documentNumbers.issue(
									'deliveryChallan',
									{ date: today, gstRegistrationId: series, holder, by: actor },
									context,
								)
							: null;
					// The layers each line's pieces leave, kept on it so an undo puts them back on exactly those.
					const drawnBy = new Map<string, NonNullable<PurchaseReturn['lines'][number]['drawn']>>();
					if (movesStock(doc)) {
						const hold = await this.holdToEmpty(fresh, context);
						for (const line of fresh.lines) {
							const drawn = drawEntryPieces(layers, line.entryLineId, place, line.quantity);
							if (!drawn) throw new StockMovementRefusedError(line.variantId);
							for (const part of drawn)
								await this.movement.consumeLayer(part.layerId, part.quantity, context);
							drawnBy.set(line.lineId, drawn);
							await this.movement.move(
								{
									variantId: line.variantId,
									productId: line.productId,
									quantityDelta: -line.quantity,
									// Every line of a return from a hold is on the hold's own item (`returnable`).
									heldDelta: hold ? -line.quantity : 0,
									source: 'purchase_return',
									reasonCode: null,
									note: doc.noteToSupplier,
									referenceType: 'purchase_return',
									referenceId: doc.id,
									referenceNumber: number,
									actorUserId: actor,
									approverUserId: null,
									at: now,
									// §1: the pieces leave the location the return is sent from, whose own row covers them: it was
									// read before this transaction, and another step may have taken them since.
									locationId: fresh.locationId,
									guardLocation: true,
								},
								context,
							);
						}
						if (hold) {
							const left = hold.quantity - piecesOf(fresh);
							await this.holds.save(
								left > 0
									? { ...hold, quantity: left }
									: { ...hold, status: 'returned', closedAt: now, closedBy: actor },
								context,
							);
						}
					}
					// C-04: the supplier as the return is sent, read in this transaction. Copied value: kept as issued on
					// purpose; the note and the challan print it from now on, whatever the supplier record says later.
					// A draft left out when their details changed already keeps the ones from before.
					const supplier = await this.suppliers.findById(doc.supplierId, context);
					const next: PurchaseReturn = {
						...fresh,
						lines: fresh.lines.map((line) => {
							const drawn = drawnBy.get(line.lineId);
							return drawn ? { ...line, drawn } : line;
						}),
						supplierOnPaper:
							fresh.supplierOnPaper ?? (supplier ? supplierOnPaper(supplier, 'atIssue') : null),
						status: 'sent',
						number,
						// Copied values: the paper and the challan's registration are kept as issued on purpose.
						paper: 'purchaseReturnNote',
						challanNumber,
						...(challanNumber ? { challanRegistrationId: series } : {}),
						courier: body.courier,
						docket: body.docket,
						sentAt: now,
						sentBy: actor,
						updatedAt: now,
						updatedBy: actor,
					};
					const version = await this.returns.save(next, doc.version, context);
					await this.creditEntry(entry.id, [next], context);
					// The return in the books, in this same transaction (Postings and Convert brief P1).
					await this.books.purchaseReturnSent(next, entry.itcClaimable, context, actor);
					const units = describeUnits(
						next.lines.map((line) => ({ units: line.quantity, soldBy: line.soldBy })),
					);
					await this.support.record(
						{
							actor,
							action: 'purchase.return.send',
							entityType: 'purchase_return',
							entityId: doc.id,
							text: `${await this.support.nameOf(actor)} sent ${number} to ${doc.supplierName}: ${next.lines.map((line) => `${formatQuantity(line.quantity, line.soldBy)} × ${line.sku}`).join(', ')}, ${formatRupees(next.totalINR)}, reason ${REASON_WORDS[next.reason]}.${movesStock(next) ? ` Stock −${units}.` : ' No stock moved.'}${challanNumber ? ` Delivery challan ${challanNumber}.` : ''}`,
							facts: { number, challanNumber },
						},
						context,
					);
					if (movesStock(doc))
						await this.searchOutbox?.request(
							[...new Set(doc.lines.map((line) => line.productId))],
							new Date(),
						);
					return { ...next, version };
				}),
			)
			.catch(async (error: unknown) => {
				if (error instanceof StockMovementRefusedError) {
					const line = fresh.lines.find((row) => row.variantId === error.variantId);
					const short = await this.places.shortHere(error, line);
					throw short ?? piecesMoved();
				}
				throw error;
			});
	}

	/**
	 * The hold a return takes its pieces from, read in the step that sends it: another return, a release or a write-off
	 * may have taken from it since the return was checked. Refused when it is closed, or no longer covers the pieces.
	 */
	private async holdToEmpty(doc: PurchaseReturn, context: TransactionContext): Promise<StockHoldRecord | null> {
		if (!doc.holdId) return null;
		const hold = await this.holds.findById(doc.holdId, context);
		if (hold?.status !== 'open') throw holdClosed();
		if (piecesOf(doc) > hold.quantity) throw piecesMoved();
		return hold;
	}

	/** Recomputes an entry's credit from its returns and saves its payment status. */
	private async creditEntry(
		entryId: string,
		changed: readonly PurchaseReturn[],
		context: Parameters<PurchaseEntryRepository['save']>[2],
	): Promise<void> {
		const entry = await this.entries.findById(entryId, context);
		if (!entry) return;
		const all = (await this.returns.forEntry(entryId)).map(
			(doc) => changed.find((row) => row.id === doc.id) ?? doc,
		);
		const next: PurchaseEntry = { ...entry, creditedINR: returnsCredit(all), updatedAt: new Date().toISOString() };
		next.paymentStatus = entryPaymentStatus(next);
		await this.entries.save(next, entry.version, context);
	}

	/** r04: their credit note, a refund, a later bill, or written off; a part settlement leaves the rest open. */
	async settle(
		id: string,
		body: PurchaseReturnSettle,
		actor: string | null,
		principal?: AuthenticatedPrincipal,
	): Promise<PurchaseReturn> {
		const doc = await this.load(id);
		if (doc.status !== 'sent')
			throw doc.status === 'draft'
				? refuse('return_settle_send_first', 'Send the return first.')
				: doc.status === 'cancelled'
					? refuse('return_is_cancelled', 'This return is cancelled.')
					: refuse('return_already_settled', 'This return is already settled.');
		const open = settlementOpen(doc.totalINR, doc.settledINR);
		if (body.amountINR > open + 0.005) {
			throw refuse('settle_too_much', `Only ${formatRupees(open)} is still open on this return.`, 'amountINR', {
				openINR: open,
			});
		}
		if (body.amountINR <= 0) throw refuse('amount_positive', 'The amount must be more than ₹0.', 'amountINR');
		const stamp = await checkDay(this.dates, 'purchaseReturn.settledOn', body.date, principal, {
			record: sentBackFacts(doc),
			path: 'date',
		});
		const credit = await this.creditNoteOf(doc, body, principal);
		const receivedInLedgerId =
			body.how === 'refund' ? await this.books.supplierBank(body.receivedInLedgerId) : null;
		const now = new Date().toISOString();
		const settledINR = roundMoney(doc.settledINR + body.amountINR);
		const done = settlementOpen(doc.totalINR, settledINR) <= 0.005;
		const settlement: PurchaseReturn['settlements'][number] = {
			id: `prs_${randomUUID()}`,
			how: body.how,
			reference: body.reference,
			...(credit ? { noteDate: credit.date } : {}),
			date: body.date,
			amountINR: body.amountINR,
			attachmentAssetId: body.attachmentAssetId,
			...(receivedInLedgerId ? { receivedInLedgerId } : {}),
			by: actor,
			at: now,
		};
		const next: PurchaseReturn = {
			...doc,
			settlements: [...doc.settlements, settlement],
			settledINR,
			status: done ? 'settled' : 'sent',
			settledAt: done ? now : null,
			settledBy: done ? actor : null,
			updatedAt: now,
			updatedBy: actor,
		};
		const settle = async (context: TransactionContext): Promise<PurchaseReturn> => {
			if (credit) await this.takeShare(doc, credit, body, context);
			const version = await this.returns.save(next, doc.version, context);
			await this.creditEntry(doc.purchaseEntryId, [next], context);
			const booked = await this.books.purchaseReturnSettled(next, settlement, context, actor, stamp);
			await this.support.record(
				{
					actor,
					action: 'purchase.return.settle',
					entityType: 'purchase_return',
					entityId: doc.id,
					text: `${await this.support.nameOf(actor)} settled ${formatRupees(body.amountINR)} of ${doc.number} with ${SETTLED_WORDS[body.how]}${body.reference ? ` ${body.reference}` : ''}.${done ? '' : ` ${formatRupees(settlementOpen(doc.totalINR, settledINR))} stays open.`}`,
					// A refund's entry says the day in its own line; a credit note or a later bill posts none here.
					facts: stamped({}, booked ? null : stamp, {
						what: 'purchaseReturn',
						documentId: doc.id,
						number: String(doc.number),
						party: doc.supplierName,
						amountPaise: Math.round(body.amountINR * 100),
						locationId: doc.locationId,
						voucherId: null,
						reason: null,
					}),
				},
				context,
			);
			return { ...next, version };
		};
		return this.sharingNote(() =>
			this.support.adding('purchaseReturnSettlement', settle, () => ({ id: settlement.id })),
		);
	}

	/**
	 * The supplier's credit note a settlement names, by its number and its own date; null when the return is settled
	 * another way, or the note has no number. The years its key needs are rule data, read before the transaction.
	 */
	private async creditNoteOf(
		doc: Pick<PurchaseReturn, 'supplierId' | 'purchaseEntryId'>,
		body: Pick<PurchaseReturnSettle, 'how' | 'reference' | 'date' | 'noteDate'>,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{
		key: string;
		number: string;
		date: string;
		keyOf: (number: string, date: string) => string | null;
	} | null> {
		if (body.how !== 'credit_note' || !body.reference) return null;
		const date = body.noteDate ?? body.date;
		await checkDay(this.dates, 'purchaseReturn.noteDate', date, principal, {
			record: supplierNoteFacts(await this.entries.findById(doc.purchaseEntryId)),
			path: 'noteDate',
		});
		const years = await this.documentNumbers.years();
		const keyOf = (number: string, on: string) =>
			returnCreditNoteKey({ supplierId: doc.supplierId, number, date: on }, years);
		const key = keyOf(body.reference, date);
		return key ? { key, number: body.reference, date, keyOf } : null;
	}

	/** Every share of a credit note kept on the supplier's returns, each return once. */
	private async sharesOf(
		supplierId: string,
		credit: { key: string; keyOf: (number: string, date: string) => string | null },
	): Promise<{ id: string; number: string; paise: number }[]> {
		return (await this.returns.forSupplier(supplierId)).flatMap((other) => {
			const paise = other.settlements
				.filter(
					(row) =>
						row.how === 'credit_note' &&
						!!row.reference &&
						credit.keyOf(row.reference, row.noteDate ?? row.date) === credit.key,
				)
				.reduce((sum, row) => sum + toPaise(row.amountINR), 0);
			return paise ? [{ id: other.id, number: other.number ?? '', paise }] : [];
		});
	}

	/**
	 * This return's share taken from its supplier's credit note, in the settlement's own transaction: the shares of every
	 * return the note settles never come to more than its total (core `creditNoteShare`). The first share kept for a note
	 * counts the shares settled with it before its total was kept.
	 */
	private async takeShare(
		doc: PurchaseReturn,
		credit: NonNullable<Awaited<ReturnType<PurchaseReturnsService['creditNoteOf']>>>,
		body: PurchaseReturnSettle,
		context: TransactionContext,
	): Promise<void> {
		const kept = await this.returns.creditNote(credit.key, context);
		const usedPaise =
			kept?.usedPaise ??
			(await this.sharesOf(doc.supplierId, credit)).reduce((sum, share) => sum + share.paise, 0);
		const share = creditNoteShare({
			statedPaise: body.noteTotalINR ? toPaise(body.noteTotalINR) : null,
			keptPaise: kept?.totalPaise ?? null,
			usedPaise,
			sharePaise: toPaise(body.amountINR),
		});
		if (!share.ok)
			throw share.problem === 'credit_note_below_used'
				? refuse(
						'credit_note_below_used',
						`Credit note ${credit.number} already settles ${formatRupees(fromPaise(usedPaise))}. Its total cannot be less.`,
						'noteTotalINR',
						{ number: credit.number, usedINR: fromPaise(usedPaise) },
					)
				: refuse(
						'credit_note_over_total',
						`Credit note ${credit.number} is for ${formatRupees(fromPaise(share.totalPaise))} and ${formatRupees(fromPaise(share.leftPaise))} of it is left. Settle at most that much with it.`,
						'amountINR',
						{
							number: credit.number,
							totalINR: fromPaise(share.totalPaise),
							leftINR: fromPaise(share.leftPaise),
						},
					);
		await this.returns.saveCreditNote(
			{
				key: credit.key,
				supplierId: doc.supplierId,
				number: kept?.number ?? credit.number,
				date: kept?.date ?? credit.date,
				totalPaise: share.totalPaise,
				usedPaise: share.usedPaise,
			},
			kept?.usedPaise ?? null,
			context,
		);
	}

	/** Runs a settlement again when another return used the same credit note at the same moment: it reads the note anew. */
	private async sharingNote<T>(work: () => Promise<T>): Promise<T> {
		for (let attempt = 1; ; attempt += 1) {
			try {
				return await this.support.guardStale(work);
			} catch (error) {
				if (!(error instanceof CreditNoteUsedMeanwhileError) || attempt >= NOTE_ATTEMPTS) throw error;
			}
		}
	}

	/** What a supplier's credit note already settles, for the return about to be settled with it. */
	async creditNoteUse(
		id: string,
		query: ReturnCreditNoteQuery,
		principal?: AuthenticatedPrincipal,
	): Promise<ReturnCreditNoteUse> {
		const doc = await this.load(id);
		const credit = await this.creditNoteOf(
			doc,
			{ how: 'credit_note', reference: query.number, date: query.date, noteDate: query.date },
			principal,
		);
		if (!credit) return { number: query.number, totalINR: null, usedINR: 0, leftINR: null, returns: [] };
		const [kept, shares] = await Promise.all([
			this.returns.creditNote(credit.key),
			this.sharesOf(doc.supplierId, credit),
		]);
		const usedPaise = shares.reduce((sum, share) => sum + share.paise, 0);
		return {
			number: kept?.number ?? credit.number,
			totalINR: kept ? fromPaise(kept.totalPaise) : null,
			usedINR: fromPaise(usedPaise),
			leftINR: kept ? fromPaise(Math.max(0, kept.totalPaise - usedPaise)) : null,
			returns: shares.map((share) => ({ id: share.id, number: share.number, amountINR: fromPaise(share.paise) })),
		};
	}

	async activity(id: string) {
		await this.load(id);
		return this.support.activity('purchase_return', [id]);
	}

	/** An entry's Returns tab; an entry that doesn't exist answers as one out of reach does (V-19). */
	async forEntry(entryId: string): Promise<PurchaseReturn[]> {
		if (!(await this.entries.findById(entryId))) throw missing('Purchase entry');
		return this.returns.forEntry(entryId);
	}
}
