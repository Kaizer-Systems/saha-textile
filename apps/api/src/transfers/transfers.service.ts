import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	type OnModuleInit,
	Optional,
} from '@nestjs/common';
import type {
	InventoryCostLayer,
	Location,
	LocationStockQuery,
	LocationStockView,
	StockTransfer,
	TransferCancelWrite,
	TransferDecisionWrite,
	TransferLine,
	TransferList,
	TransferListQuery,
	TransferEWayBillWrite,
	TransferBackWrite,
	TransferPackWrite,
	TransferReceiveWrite,
	TransferRequestWrite,
	TransferRow,
	TransferStatus,
	TransferUndoChecks,
	TransferUndoWrite,
	TransferView,
} from '@saha-textile/contracts';
import {
	aboveEWayBillLimit,
	arrivedCostINR,
	boughtOnLine,
	branchInvoice,
	carrierClaimOf,
	defaultStockLocation,
	dispatchBlockers,
	drawnValueINR,
	StockMovementRefusedError,
	entriesInForce,
	eWayBillCancelOpenUntil,
	fifoDraw,
	gstinsInOneState,
	inputTaxHalves,
	inputTaxReversalPosting,
	istDay,
	oneRate,
	splitArrived,
	transferConsignmentINR,
	transferDispatchPosting,
	transferEWayBillProblem,
	transferLeftAt,
	transferLeftOn,
	transferOutlookINR,
	transferReceivePosting,
	transferRegistrationProblem,
	transitLossInputTax,
	type AdminOrderRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type InventoryCostLayerRepository,
	type LocationRepository,
	type OrderSettingsRepository,
	type ShopDetailsRepository,
	type StockHoldRepository,
	type StockMovementPort,
	type StockReadRepository,
	type TransactionContext,
	type TransactionManagerPort,
	type TransferPostingRow,
	type TransferRepository,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { addingOnce } from '../common/once/adding-once';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { DocumentFormatsService } from '../documents/document-formats.service';
import { EDocsService, type EWayBillChange } from '../edocs/edocs.service';
import { hsnRates } from '../gst/gst-law-entries';
import { GstLocations } from '../gst/gst-locations';
import {
	ADMIN_ORDER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	INVENTORY_COST_LAYER_REPOSITORY,
	LOCATION_REPOSITORY,
	ORDER_SETTINGS_REPOSITORY,
	SHOP_DETAILS_REPOSITORY,
	STOCK_HOLD_REPOSITORY,
	STOCK_MOVEMENT,
	STOCK_READ_REPOSITORY,
	TRANSACTION_MANAGER,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal, refusedAs } from '../ledger/accounts-refusal';
import { seeListOr, seesPlace } from '../locations/location-reach.guard';
import { LedgerService } from '../ledger/ledger.service';
import { mayPostWhenClosed } from '../ledger/may-post';
import { LocationsService } from '../locations/locations.service';
import { DocumentNumbersService } from '../orders-setup/document-numbers.service';
import { transferDocument } from './transfer-print';

const refuse = (code: string) => new BadRequestException(accountsRefusal(code));
const conflict = (code: string) => new ConflictException(accountsRefusal(code));
type Scope = { all: boolean; ids: readonly string[]; userId: string | null };

/** Free to sell at a location: on hand less held and kept for orders. */
const freeOf = (row: { onHand: number; held: number; reserved: number } | undefined) =>
	row ? row.onHand - row.held - row.reserved : 0;

/**
 * Stock transfers between locations (accounts brief N; D15, D19). Request → approve at the sender (the pieces are
 * kept for it) → pack on the stock-out checklist and dispatch (the cost layers leave with the pieces; a delivery
 * challan, or a branch invoice with IGST to another GSTIN; the e-way bill above the threshold) → receive on the stock-in
 * checklist (layers re-made at the receiver at the same cost; short pieces a carrier claim or a transit loss; damaged
 * ones held). Each step writes stock, books and the audit log in one transaction.
 */
@Injectable()
export class TransfersService implements OnModuleInit {
	/** The books' one rule for which GST registration a location's documents are numbered under (audit V-02). */
	private readonly gst: GstLocations;

	constructor(
		@Inject(TRANSFER_REPOSITORY) private readonly repo: TransferRepository,
		@Inject(STOCK_MOVEMENT)
		private readonly stock: Pick<StockMovementPort, 'move' | 'locationStock' | 'consumeLayer'>,
		@Inject(INVENTORY_COST_LAYER_REPOSITORY)
		private readonly layers: Pick<
			InventoryCostLayerRepository,
			'listOpenLayers' | 'layersByIds' | 'createLayer' | 'releaseFifo'
		>,
		@Inject(STOCK_READ_REPOSITORY) private readonly items: Pick<StockReadRepository, 'items' | 'list'>,
		@Inject(STOCK_HOLD_REPOSITORY) private readonly holds: Pick<StockHoldRepository, 'save'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list' | 'versionAt'>,
		@Inject(COMPANY_REPOSITORY)
		private readonly company: Pick<CompanyRepository, 'getRegistration' | 'findRegistrationByGstin'>,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(TRANSACTION_MANAGER) private readonly tx: TransactionManagerPort,
		@Inject(ORDER_SETTINGS_REPOSITORY) private readonly orderSettings: Pick<OrderSettingsRepository, 'get'>,
		private readonly formats: DocumentFormatsService,
		private readonly reach: LocationsService,
		private readonly numbers: DocumentNumbersService,
		private readonly ledger: LedgerService,
		/** Owner lock 12 Dec 2026: a branch invoice's and a transit loss's GST rates are RS-HSN-RATES'. */
		@Inject(AccountsTemplatesService) private readonly templates: Pick<AccountsTemplatesService, 'ruleSetEntries'>,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check' | 'checkRange'>,
		/** One DC series (owner, 23 Dec 2026): the home registration, whose GSTIN is on Shop details. */
		@Inject(SHOP_DETAILS_REPOSITORY) shop: Pick<ShopDetailsRepository, 'get'>,
		@Optional()
		@Inject(EDocsService)
		private readonly edocs: Pick<
			EDocsService,
			'onEWayBillChange' | 'recordForTransfer' | 'eWayBillLimit'
		> | null = null,
	) {
		this.gst = new GstLocations(locations, shop, company);
	}

	/** EW6: a change to a transfer's e-way bill (Update vehicle, Extend, Cancel) keeps the transfer's copy in step. */
	onModuleInit(): void {
		this.edocs?.onEWayBillChange((change) => this.eWayBillChanged(change));
	}

	/**
	 * A cancelled bill clears the transfer's number (EB-D4); a new vehicle replaces the one typed at packing. In the step
	 * that saves the bill's record.
	 */
	async eWayBillChanged(change: EWayBillChange): Promise<void> {
		const { transferId } = change;
		if (!transferId) return;
		await this.tx.withTransaction(async (context) => {
			const transfer = await this.repo.get(transferId, context);
			if (!transfer) return;
			const saved = await this.save(
				{
					...transfer,
					ewayBillNumber: change.action === 'cancel' ? null : change.ewbNumber,
					vehicle: (change.action !== 'cancel' && change.vehicleOrDocumentNo) || transfer.vehicle,
					updatedAt: change.at,
				},
				transfer.version,
				context,
			);
			await this.log(change.by, `transfer.eway_bill_${change.action}`, saved, context);
		});
	}

	/** Saved over the version its page read, or refused when somebody else saved the transfer since. */
	private save(transfer: StockTransfer, version: number, context: TransactionContext): Promise<StockTransfer> {
		return this.repo.save(transfer, version, context).catch(refusedAs('transfer_changed'));
	}

	private async scope(principal: AuthenticatedPrincipal | undefined): Promise<Scope> {
		const scope = await this.reach.scope(principal);
		return { all: scope.all, ids: scope.ids, userId: principal?.userId ?? null };
	}

	private inReach(scope: Scope, locationId: string): boolean {
		return scope.all || scope.ids.includes(locationId);
	}

	/** Whether the person may look at one end of a transfer (Works here or Can only look, from the place guard). */
	private sees(
		principal: AuthenticatedPrincipal | undefined,
		transfer: Pick<StockTransfer, 'fromLocationId' | 'toLocationId'>,
	): boolean {
		return seesPlace(principal, transfer.fromLocationId) || seesPlace(principal, transfer.toLocationId);
	}

	/**
	 * Rule 138 (owner lock, 12 Dec 2026): the value above which a transfer's goods need an e-way bill on a day, between
	 * its two locations' States, from RS-GST through the e-document service; null without it or with no limit in force.
	 */
	private async eWayBillLimitFor(
		transfer: Pick<StockTransfer, 'fromLocationId' | 'toLocationId'>,
		day: string,
	): Promise<number | null> {
		if (!this.edocs) return null;
		const all = await this.locations.list();
		const state = (id: string) => all.find((l) => l.id === id)?.stateCode ?? null;
		return this.edocs.eWayBillLimit(day, state(transfer.fromLocationId), state(transfer.toLocationId));
	}

	async get(id: string, context?: TransactionContext): Promise<StockTransfer> {
		const transfer = await this.repo.get(id, context);
		if (!transfer) throw new NotFoundException(accountsRefusal('transfer_not_found'));
		return transfer;
	}

	private step(transfer: StockTransfer, status: TransferStatus, by: string | null, at: string): StockTransfer {
		return {
			...transfer,
			status,
			updatedAt: at,
			timeline: [...transfer.timeline, { status, at, by, byName: null }],
		};
	}

	private async log(by: string | null, action: string, transfer: StockTransfer, context?: TransactionContext) {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: 'stockTransfer',
				entityId: transfer.id,
				severity: 'info',
				retentionTier: 'books',
				diffs: [],
				metadata: { number: transfer.number, status: transfer.status },
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: new Date().toISOString(),
			},
			context,
		);
	}

	/** N2: ask another location for stock, for this location or for an order. */
	async request(
		write: TransferRequestWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		if (!this.inReach(scope, write.toLocationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		await this.refuseNeededBy(write, principal, now);
		return this.start(write, scope, now, 'receiver');
	}

	/** Needed by, when a day was picked: from today to the planning horizon (Settings › Date rules), as its calendar shows. */
	private async refuseNeededBy(
		write: Pick<TransferRequestWrite, 'neededBy'>,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		if (write.neededBy)
			await this.dates.check('transfer.neededBy', write.neededBy, { person: datePersonOf(principal), now });
	}

	/**
	 * Revision 6, C1: the sender sends stock without being asked. Sending is the approval, so the pieces are kept for
	 * the transfer at once and it starts at the stock-out checklist.
	 */
	async send(
		write: TransferRequestWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		if (!this.inReach(scope, write.fromLocationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		await this.refuseNeededBy(write, principal, now);
		return this.start(write, scope, now, 'sender');
	}

	private async start(
		write: TransferRequestWrite,
		scope: Scope,
		now: Date,
		startedBy: StockTransfer['startedBy'],
		/** For a transfer back: judges it in the step that sends it, and answers with the transfer it sends back. */
		sentBack: ((context: TransactionContext) => Promise<StockTransfer>) | null = null,
	): Promise<StockTransfer> {
		if (write.fromLocationId === write.toLocationId) throw refuse('transfer_same_location');
		const all = await this.locations.list();
		const active = (id: string) => all.find((l) => l.id === id && l.active);
		if (!active(write.fromLocationId) || !active(write.toLocationId)) throw refuse('location_unknown');
		await this.registrations(all, write.fromLocationId, write.toLocationId);
		const facts = await this.items.items(write.lines.map((l) => l.variantId));
		const lines: TransferLine[] = write.lines.map((line) => {
			const fact = facts.get(line.variantId);
			if (!fact || fact.productType === 'bundle') throw refuse('transfer_item_unknown');
			return {
				lineId: `trl_${randomUUID()}`,
				variantId: line.variantId,
				productId: fact.productId,
				sku: fact.sku,
				title: [fact.title['en'] ?? Object.values(fact.title)[0] ?? fact.sku, fact.optionsLabel]
					.filter(Boolean)
					.join(' · '),
				// Follows the product until Dispatch reads it again (`hsnNow`).
				hsn: fact.hsnCode,
				soldBy: fact.soldBy,
				quantity: line.quantity,
				packed: 0,
				arrived: null,
				damaged: null,
				note: '',
				drawn: [],
				valueINR: null,
				holdId: null,
			};
		});
		const order = write.forOrderId ? await this.orders.findById(write.forOrderId) : null;
		if (write.forOrderId && !order) throw refuse('transfer_order_unknown');
		const at = now.toISOString();
		const save = async (context: TransactionContext): Promise<StockTransfer> => {
			const backOf = sentBack ? await sentBack(context) : null;
			const transferId = `tr_${randomUUID()}`;
			const transfer: StockTransfer = {
				id: transferId,
				number: await this.numbers.issue(
					'stockTransfer',
					{ date: now, holder: { kind: 'transfer', id: transferId }, by: scope.userId },
					context,
				),
				status: 'requested',
				fromLocationId: write.fromLocationId,
				toLocationId: write.toLocationId,
				lines,
				neededBy: write.neededBy,
				forOrderId: order?.id ?? null,
				forOrderNumber: order?.orderNumber ?? null,
				note: write.note,
				crossGstin: false,
				sealNumber: '',
				boxes: null,
				photoAssetIds: [],
				vehicle: '',
				ewayBillNumber: null,
				challanNumber: null,
				branchInvoice: null,
				valueINR: 0,
				short: null,
				shortValueINR: 0,
				claimEntries: [],
				lostInputTax: null,
				startedBy,
				rejectReason: null,
				undo: null,
				// B7-ED5: the link both ways is written in this one transaction; transfer numbers never change.
				backOf: backOf ? { id: backOf.id, number: backOf.number } : null,
				sentBackBy: [],
				voucherIds: [],
				timeline: [{ status: 'requested', at, by: scope.userId, byName: null }],
				requestedBy: scope.userId,
				version: 0,
				createdAt: at,
				updatedAt: at,
			};
			if (startedBy === 'receiver') {
				await this.repo.insert(transfer, context);
				await this.log(scope.userId, 'transfer.request', transfer, context);
				return transfer;
			}
			await this.keep(transfer, scope.userId, at, context);
			const sent = this.step(transfer, 'packing', scope.userId, at);
			await this.repo.insert(sent, context);
			await this.log(scope.userId, 'transfer.send', sent, context);
			if (backOf) {
				const linked = await this.save(
					{
						...backOf,
						sentBackBy: [...backOf.sentBackBy, { id: sent.id, number: sent.number }],
						updatedAt: at,
					},
					backOf.version,
					context,
				);
				await this.log(scope.userId, 'transfer.sent_back', linked, context);
			}
			return sent;
		};
		return addingOnce(this.tx, 'transfer', save, (transfer) => transfer);
	}

	/**
	 * Keeps the pieces for the transfer at the sender, refusing a line with too little free there and saying how many
	 * are. Read in this transaction, and the sender's own row covers each line as it is kept: two transfers asking for
	 * the last piece at one moment can't both keep it.
	 */
	private async keep(transfer: StockTransfer, by: string | null, at: string, context: TransactionContext) {
		const here = await this.stock.locationStock(
			transfer.lines.map((l) => l.variantId),
			context,
		);
		for (const line of transfer.lines) {
			const row = here.find((r) => r.variantId === line.variantId && r.locationId === transfer.fromLocationId);
			if (freeOf(row) < line.quantity) throw await this.shortAt(transfer, line, row);
			await this.takeAt(transfer, line, () =>
				this.stock.move(
					{
						variantId: line.variantId,
						productId: line.productId,
						quantityDelta: 0,
						heldDelta: 0,
						reservedDelta: line.quantity,
						source: 'transfer',
						reasonCode: 'transfer_kept',
						note: null,
						referenceType: 'stockTransfer',
						referenceId: transfer.id,
						referenceNumber: transfer.number,
						actorUserId: by,
						approverUserId: by,
						at,
						locationId: transfer.fromLocationId,
						guardLocation: true,
					},
					context,
				),
			);
		}
	}

	/** The refusal for a line the sender can't cover: how many of it are free there now. */
	private async shortAt(
		transfer: Pick<StockTransfer, 'fromLocationId'>,
		line: Pick<TransferLine, 'sku' | 'soldBy'>,
		here: { onHand: number; held: number; reserved: number } | undefined,
	): Promise<ConflictException> {
		const place = (await this.locations.list()).find((l) => l.id === transfer.fromLocationId)?.name ?? '';
		return new ConflictException(
			accountsRefusal(`transfer_not_enough_stock:${line.sku}`, {
				place,
				soldBy: line.soldBy,
				freeQty: Math.max(0, freeOf(here)),
				onHandQty: here?.onHand ?? 0,
				heldQty: here?.held ?? 0,
				reservedQty: here?.reserved ?? 0,
			}),
		);
	}

	/** One line's move out of the sender's stock, its place's own refusal said as the check before it says it. */
	private async takeAt<T>(transfer: StockTransfer, line: TransferLine, move: () => Promise<T>): Promise<T> {
		try {
			return await move();
		} catch (error) {
			if (error instanceof StockMovementRefusedError && error.here)
				throw await this.shortAt(transfer, line, error.here);
			throw error;
		}
	}

	/** At the sender: approve (the pieces are kept for this transfer) or reject with a reason. */
	async decide(
		id: string,
		write: TransferDecisionWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.get(id, context);
			if (!this.inReach(scope, transfer.fromLocationId))
				throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
			if (transfer.status !== 'requested') throw conflict('transfer_not_waiting');
			if (!write.approve) {
				if (write.reason.length < 3) throw refuse('transfer_reason_needed');
				const rejected = { ...this.step(transfer, 'rejected', scope.userId, at), rejectReason: write.reason };
				const saved = await this.save(rejected, write.version, context);
				await this.log(scope.userId, 'transfer.reject', saved, context);
				return saved;
			}
			await this.keep(transfer, scope.userId, at, context);
			const saved = await this.save(this.step(transfer, 'packing', scope.userId, at), write.version, context);
			await this.log(scope.userId, 'transfer.approve', saved, context);
			return saved;
		});
	}

	/** Releases what an approved transfer kept at the sender. */
	private async release(transfer: StockTransfer, by: string | null, at: string, context: TransactionContext) {
		for (const line of transfer.lines)
			await this.stock.move(
				{
					variantId: line.variantId,
					productId: line.productId,
					quantityDelta: 0,
					heldDelta: 0,
					reservedDelta: -line.quantity,
					source: 'transfer',
					reasonCode: 'transfer_released',
					note: null,
					referenceType: 'stockTransfer',
					referenceId: transfer.id,
					referenceNumber: transfer.number,
					actorUserId: by,
					approverUserId: null,
					at,
					locationId: transfer.fromLocationId,
				},
				context,
			);
	}

	/** Before it leaves: the asker or the sender may cancel; what was kept is let go. */
	async cancel(
		id: string,
		write: TransferCancelWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.get(id, context);
			if (!this.inReach(scope, transfer.fromLocationId) && !this.inReach(scope, transfer.toLocationId))
				throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
			if (transfer.status !== 'requested' && transfer.status !== 'packing')
				throw conflict('transfer_already_left');
			if (transfer.status === 'packing') await this.release(transfer, scope.userId, at, context);
			const cancelled = { ...this.step(transfer, 'cancelled', scope.userId, at), rejectReason: write.reason };
			const saved = await this.save(cancelled, write.version, context);
			await this.log(scope.userId, 'transfer.cancel', saved, context);
			return saved;
		});
	}

	/**
	 * B7-ED5: what the cancel pop-up checks on a transfer in transit, for the day the books would date the undo: nothing
	 * received there, one GSTIN (a branch invoice's undo needs a credit note against it, which no document makes yet),
	 * no live e-way bill (cancel it first; past its cancel window it can't be undone), and the books open that day.
	 */
	private async checksFor(
		transfer: StockTransfer,
		on: string,
		now: Date,
		/** A-22: the person asking may post into a month closed for staff. */
		mayPost = false,
	): Promise<TransferUndoChecks> {
		const received =
			transfer.status === 'received' ||
			transfer.status === 'received_short' ||
			transfer.lines.some((line) => line.arrived !== null);
		// EW4 cancelling a bill clears the transfer's number: none is live then. One with no date made can't be judged.
		const cancelUntil = transfer.ewayBillMadeAt ? eWayBillCancelOpenUntil(transfer.ewayBillMadeAt) : null;
		const eway: TransferUndoChecks['eway'] = !transfer.ewayBillNumber
			? 'none'
			: cancelUntil && now.getTime() <= Date.parse(cancelUntil)
				? 'live'
				: 'too_old';
		// One after the other: `undo` asks inside its own step, whose session takes one read at a time.
		const booksOpen = await this.ledger.dayOpenFor(on, 'stockTransfer', null, mayPost);
		const dispatch = await this.ledger.voucherByKey(`stockTransfer:${transfer.id}:dispatch`);
		return {
			on,
			leftOn: transferLeftOn(transfer),
			received,
			crossGstin: transfer.crossGstin,
			eway,
			ewayCancelUntil: eway === 'live' ? cancelUntil : null,
			booksOpen,
			dispatchEntry: dispatch?.number ?? null,
			allowed:
				transfer.status === 'in_transit' && !received && !transfer.crossGstin && eway === 'none' && booksOpen,
		};
	}

	/** B7-ED5: the cancel pop-up's checks, for the sender. */
	async undoChecks(
		id: string,
		on: string | undefined,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<TransferUndoChecks> {
		const scope = await this.scope(principal);
		const transfer = await this.get(id);
		if (!this.inReach(scope, transfer.fromLocationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		return this.checksFor(transfer, on ?? istDay(now), now, mayPostWhenClosed(principal));
	}

	/**
	 * B7-ED5 (owner, 22 Dec 2026: "build all three as drawn, each undo and its entry's lock together"): a transfer in
	 * transit cancelled at the sender. "The goods never left" (today) or "Return to sender" (the day they came back): the
	 * pieces go back onto the cost layers they left from, free to sell at the sender again; the dispatch entry is
	 * reversed under its own key; the transfer reads cancelled, its challan keeps its number. Every refusal the pop-up
	 * shows is made here too.
	 */
	async undo(
		id: string,
		write: TransferUndoWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const at = now.toISOString();
		const today = istDay(now);
		const on = write.how === 'never_left' ? today : write.on;
		if (!on) throw refuse('transfer_undo_date_needed');
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.get(id, context);
			if (!this.inReach(scope, transfer.fromLocationId))
				throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
			if (transfer.status === 'received' || transfer.status === 'received_short')
				throw conflict('transfer_undo_received');
			if (transfer.status !== 'in_transit') throw conflict('transfer_not_in_transit');
			const checks = await this.checksFor(transfer, on, now, mayPostWhenClosed(principal));
			if (checks.received) throw conflict('transfer_undo_received');
			if (checks.crossGstin) throw refuse('transfer_undo_branch_invoice');
			if (checks.eway === 'live') throw refuse('transfer_undo_eway_live');
			if (checks.eway === 'too_old') throw refuse('transfer_undo_eway_too_old');
			if (on < checks.leftOn || on > today) throw refuse('transfer_undo_date_range');
			if (!checks.booksOpen) throw refuse('transfer_undo_books_locked');
			const reason = write.how === 'never_left' ? 'transfer_undone' : 'transfer_returned';
			for (const line of transfer.lines) {
				await this.layers.releaseFifo(
					{
						variantId: line.variantId,
						allocations: line.drawn.map((part) => ({ layerId: part.layerId, quantity: part.quantity })),
						on,
					},
					context,
				);
				await this.stock.move(
					{
						variantId: line.variantId,
						productId: line.productId,
						quantityDelta: line.quantity,
						heldDelta: 0,
						source: 'transfer',
						reasonCode: reason,
						note: write.reason,
						referenceType: 'stockTransfer',
						referenceId: transfer.id,
						referenceNumber: transfer.number,
						actorUserId: scope.userId,
						approverUserId: null,
						at,
						on,
						locationId: transfer.fromLocationId,
					},
					context,
				);
			}
			// The dispatch entry is the only one a transfer in transit has.
			const dispatch = transfer.voucherIds[0];
			const reversal = dispatch
				? await this.ledger.reverseForDocument(
						dispatch,
						{ date: on, reason: write.reason, idempotencyKey: `stockTransfer:${transfer.id}:undo` },
						context,
						scope.userId,
						mayPostWhenClosed(principal),
					)
				: null;
			const next: StockTransfer = {
				...this.step(transfer, 'cancelled', scope.userId, at),
				rejectReason: write.reason,
				undo: {
					how: write.how,
					on,
					vehicle: write.how === 'returned' ? write.vehicle : '',
					reason: write.reason,
					at,
					by: scope.userId,
					voucherId: reversal?.id ?? null,
				},
				voucherIds: reversal ? [...transfer.voucherIds, reversal.id] : transfer.voucherIds,
			};
			const saved = await this.save(next, write.version, context);
			await this.log(scope.userId, `transfer.undo_${write.how}`, saved, context);
			return saved;
		});
	}

	/** What earlier transfers back (not cancelled or rejected) already send back of each item. */
	private async sentBackAlready(transfer: StockTransfer, context?: TransactionContext): Promise<Map<string, number>> {
		const sent = new Map<string, number>();
		for (const link of transfer.sentBackBy) {
			const back = await this.repo.get(link.id, context);
			if (!back || back.status === 'cancelled' || back.status === 'rejected') continue;
			for (const line of back.lines) sent.set(line.variantId, (sent.get(line.variantId) ?? 0) + line.quantity);
		}
		return sent;
	}

	/** B7-ED5 Transfer back's offer: what came, what is free there now, the most that can go and what it costs. */
	private async backOffer(transfer: StockTransfer, now: Date): Promise<NonNullable<TransferView['back']>> {
		const [here, already, fallback] = await Promise.all([
			this.stock.locationStock(transfer.lines.map((l) => l.variantId)),
			this.sentBackAlready(transfer),
			this.defaultLocation(),
		]);
		const hsnNow = await this.hsnNow(transfer);
		const lines: NonNullable<TransferView['back']>['lines'] = [];
		for (const line of transfer.lines) {
			const received = line.arrived ?? 0;
			const free = freeOf(
				here.find((r) => r.variantId === line.variantId && r.locationId === transfer.toLocationId),
			);
			const most = Math.max(0, Math.min(received - (already.get(line.variantId) ?? 0), free));
			const open = await this.layersAt(line.variantId, transfer.toLocationId, fallback);
			const layers = fifoDraw(open, most, line.soldBy).parts.map((part) => ({
				quantity: part.quantity,
				unitCostINR: part.unitCostINR,
			}));
			lines.push({ lineId: line.lineId, hsn: hsnNow(line), received, free, most, layers });
		}
		const invoice = transfer.branchInvoice;
		const rates = invoice ? entriesInForce(await hsnRates(this.templates), istDay(now)) : [];
		return {
			route: !invoice ? 'challan' : gstinsInOneState(invoice.fromGstin, invoice.toGstin) ? 'cgst_sgst' : 'igst',
			nextNumber: await this.numbers.preview('stockTransfer', { date: now }),
			rates: rates.filter((rate) => lines.some((line) => line.hsn?.startsWith(rate.code))),
			lines,
		};
	}

	/**
	 * B7-ED5 Transfer back: a received transfer's pieces sent back the other way as a new transfer through Send stock
	 * (kept at once, packed, dispatched and received like any other), each line no more than came there less what was
	 * sent back already, and no more than is free there now (Send stock refuses that itself). Linked both ways.
	 * Round 10: nor more than the receiver's cost layers carry, refused as Dispatch would refuse it
	 * (`cost_layers_missing`), so a transfer back is never kept that can never leave. All of it is judged in the step that
	 * sends it, which also writes the original: of two sent back at once, the second counts the first.
	 */
	async sendBack(
		id: string,
		write: TransferBackWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const original = await this.get(id);
		if (!this.inReach(scope, original.toLocationId))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		// What a transfer's lines are of never changes, so they are read before the step.
		const asked = write.lines.map(({ lineId, quantity }) => {
			const line = original.lines.find((l) => l.lineId === lineId);
			if (!line) throw refuse('transfer_item_unknown');
			return { ...line, quantity };
		});
		const lines = asked
			.filter(({ quantity }) => quantity > 0)
			.map(({ variantId, quantity }) => ({ variantId, quantity }));
		if (!lines.length) throw refuse('transfer_back_nothing');
		return this.start(
			{
				fromLocationId: original.toLocationId,
				toLocationId: original.fromLocationId,
				lines,
				neededBy: null,
				forOrderId: null,
				note: write.note,
			},
			scope,
			now,
			'sender',
			(context) => this.mayGoBack(id, asked, context),
		);
	}

	/** The transfer as it is in the step that sends pieces of it back, once it has that many left to send. */
	private async mayGoBack(
		id: string,
		asked: readonly Pick<TransferLine, 'lineId' | 'variantId' | 'sku' | 'soldBy' | 'quantity'>[],
		context: TransactionContext,
	): Promise<StockTransfer> {
		const original = await this.get(id, context);
		if (original.status !== 'received' && original.status !== 'received_short')
			throw conflict('transfer_back_not_received');
		const already = await this.sentBackAlready(original, context);
		const fallback = await this.defaultLocation();
		for (const { lineId, variantId, sku, soldBy, quantity } of asked) {
			const arrived = original.lines.find((line) => line.lineId === lineId)?.arrived ?? 0;
			if (quantity > arrived - (already.get(variantId) ?? 0)) throw refuse(`transfer_back_too_many:${sku}`);
			const open = await this.layersAt(variantId, original.toLocationId, fallback, context);
			if (fifoDraw(open, quantity, soldBy).uncosted > 0) throw conflict(`cost_layers_missing:${sku}`);
		}
		return original;
	}

	/** The sender's open layers for a variant: its own, or those with no location when it is the default one. */
	private async layersAt(
		variantId: string,
		locationId: string,
		defaultId: string | null,
		context?: TransactionContext,
	) {
		return (await this.layers.listOpenLayers(variantId, context)).filter(
			(layer) => (layer.locationId ?? defaultId) === locationId,
		);
	}

	/** Layers placed before locations count as the default stock location's (F4). */
	private async defaultLocation(): Promise<string | null> {
		return defaultStockLocation(await this.locations.list());
	}

	/** What the pieces would cost if they left now (N5 decides the e-way bill on it). */
	async estimate(transfer: StockTransfer, context?: TransactionContext): Promise<number> {
		const fallback = await this.defaultLocation();
		let paise = 0;
		for (const line of transfer.lines) {
			const open = await this.layersAt(line.variantId, transfer.fromLocationId, fallback, context);
			paise += Math.round(fifoDraw(open, line.quantity, line.soldBy).valueINR * 100);
		}
		return paise / 100;
	}

	/** N5: the checklist as packed so far; with `dispatch`, it leaves in the same step. */
	async pack(
		id: string,
		write: TransferPackWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.get(id, context);
			if (!this.inReach(scope, transfer.fromLocationId))
				throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
			if (transfer.status !== 'packing') throw conflict('transfer_not_packing');
			// Leaving judges the e-way bill's times afresh; a save half way leaves unchanged ones be.
			await this.refuseEWayBillTimes(write, principal, now, write.dispatch ? undefined : transfer);
			const packed = new Map(write.lines.map((l) => [l.lineId, l.packed]));
			const next: StockTransfer = {
				...transfer,
				lines: transfer.lines.map((line) => ({
					...line,
					packed: Math.min(line.quantity, packed.get(line.lineId) ?? line.packed),
				})),
				sealNumber: write.sealNumber,
				boxes: write.boxes,
				photoAssetIds: write.photoAssetIds,
				vehicle: write.vehicle,
				ewayBillNumber: write.ewayBillNumber || null,
				// EW6B: either may still be missing, so packing can stop half way; Dispatch asks for both.
				ewayBillMadeAt: write.ewayBillMadeAt ?? null,
				ewayBillValidUntil: write.ewayBillValidUntil ?? null,
				ewayBillPdfId: write.ewayBillPdfId ?? null,
				updatedAt: at,
			};
			if (!write.dispatch) {
				const saved = await this.save(next, write.version, context);
				await this.log(scope.userId, 'transfer.pack', saved, context);
				return saved;
			}
			const dispatched = await this.dispatch(next, scope.userId, now, context);
			const saved = await this.save(dispatched, write.version, context);
			await this.log(scope.userId, 'transfer.dispatch', saved, context);
			if (saved.ewayBillNumber) await this.recordEWayBill(saved, scope.userId, now);
			return saved;
		});
	}

	/**
	 * E-way bill actions brief EW6C (EB-D8, EB-D9, approved 1 Dec): a new e-way bill for goods already on their way with
	 * none (its last one cancelled), taken as packing takes it and kept as a record as at Dispatch.
	 */
	async enterEWayBill(
		id: string,
		write: TransferEWayBillWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.get(id, context);
			if (!this.inReach(scope, transfer.fromLocationId))
				throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
			if (transfer.status !== 'in_transit') throw conflict('transfer_not_in_transit');
			// One with a bill changes it through Update vehicle, Extend or Cancel.
			if (transfer.ewayBillNumber) throw conflict('transfer_eway_bill_active');
			await this.refuseEWayBillTimes(write, principal, now);
			const problem = transferEWayBillProblem({
				ewayBillNumber: write.ewayBillNumber,
				madeAt: write.ewayBillMadeAt,
				validUntil: write.ewayBillValidUntil,
				now: at,
			});
			if (problem) throw refuse(`transfer_eway_bill:${problem}`);
			const next: StockTransfer = {
				...transfer,
				ewayBillNumber: write.ewayBillNumber,
				ewayBillMadeAt: write.ewayBillMadeAt,
				ewayBillValidUntil: write.ewayBillValidUntil,
				ewayBillPdfId: write.ewayBillPdfId ?? null,
				vehicle: write.vehicle || transfer.vehicle,
				updatedAt: at,
			};
			const result = await this.save(next, write.version, context);
			await this.log(scope.userId, 'transfer.eway_bill_entered', result, context);
			await this.recordEWayBill(result, scope.userId, now);
			return result;
		});
	}

	/** The portal's two times of an e-way bill: made no later than now, and valid until a time after that. */
	private async refuseEWayBillTimes(
		write: Pick<TransferPackWrite, 'ewayBillMadeAt' | 'ewayBillValidUntil'>,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
		saved?: Pick<StockTransfer, 'ewayBillMadeAt' | 'ewayBillValidUntil'>,
	): Promise<void> {
		await this.dates.checkRange(
			{ from: 'transfer.ewayBillMadeAt', to: 'transfer.ewayBillValidUntil' },
			{ from: write.ewayBillMadeAt ?? null, to: write.ewayBillValidUntil ?? null },
			{
				person: datePersonOf(principal),
				now,
				saved: { from: saved?.ewayBillMadeAt, to: saved?.ewayBillValidUntil },
			},
		);
	}

	/**
	 * EW6: the e-way bill typed at packing becomes a record once the goods leave, named to the receiving end. In the step
	 * that saves its number on the transfer.
	 */
	private async recordEWayBill(transfer: StockTransfer, by: string | null, now: Date): Promise<void> {
		if (!this.edocs) return;
		// Locations are switched off, never deleted, and the dispatch has just read this one.
		const to = (await this.locations.list()).find((l) => l.id === transfer.toLocationId) as Location;
		await this.edocs.recordForTransfer(
			transfer,
			{ name: to.name, gstin: transfer.branchInvoice?.toGstin ?? null },
			by ?? 'system',
			now,
		);
	}

	/**
	 * What Dispatch will make if it leaves now, and the value its e-way bill is judged on: a branch invoice when each end
	 * is registered under two GSTINs, judged with its tax; otherwise a challan, at cost (core `transferOutlookINR`).
	 * Dispatch asks in its own step, whose session takes one read at a time.
	 */
	private async dispatchOutlook(
		transfer: StockTransfer,
		all: readonly Location[],
		now: Date,
		context?: TransactionContext,
	): Promise<{ crossGstin: boolean; ewayValueINR: number }> {
		const byId = new Map(all.map((l) => [l.id, l]));
		const sender = await this.registrationOf(byId.get(transfer.fromLocationId));
		const receiver = await this.registrationOf(byId.get(transfer.toLocationId));
		const crossGstin = !!sender && !!receiver && sender.gstin !== receiver.gstin;
		const fallback = await this.defaultLocation();
		const hsnNow = await this.hsnNow(transfer);
		const lines = [];
		for (const line of transfer.lines) {
			const open = await this.layersAt(line.variantId, transfer.fromLocationId, fallback, context);
			const valueINR = fifoDraw(open, line.quantity, line.soldBy).valueINR;
			lines.push({ sku: line.sku, hsn: hsnNow(line), quantity: line.quantity, valueINR });
		}
		const tax = crossGstin
			? {
					intraState: gstinsInOneState(sender.gstin, receiver.gstin),
					on: istDay(now),
					rates: await hsnRates(this.templates),
				}
			: null;
		return { crossGstin, ewayValueINR: transferOutlookINR(lines, tax) };
	}

	/**
	 * The HSN each line's piece is sold under now. A line copies it when the transfer is asked for, and Dispatch reads it
	 * again, so a code put right in between is the one its papers print; the line then keeps it as issued. Receive reads it
	 * once more for the tax on pieces lost, so stock already on its way with no code, or one with no rate, isn't stuck. A
	 * piece no longer found keeps the line's own.
	 */
	private async hsnNow(transfer: StockTransfer): Promise<(line: TransferLine) => string | null> {
		const facts = await this.items.items(transfer.lines.map((line) => line.variantId));
		return (line) => {
			const fact = facts.get(line.variantId);
			return fact ? fact.hsnCode : line.hsn;
		};
	}

	private async registrationOf(location: Location | undefined) {
		return location?.gstRegistrationId ? this.company.getRegistration(location.gstRegistrationId) : null;
	}

	/** Each end's GST registration; a move to another State is refused unless both have one (REQUEST-37). */
	private async registrations(all: readonly Location[], fromId: string, toId: string) {
		const byId = new Map(all.map((l) => [l.id, l]));
		const stateOf = new Map(all.map((l) => [l.id, l.stateCode]));
		// One after the other: a dispatch asks in its own step, whose session takes one read at a time.
		const sender = await this.registrationOf(byId.get(fromId));
		const receiver = await this.registrationOf(byId.get(toId));
		const problem = transferRegistrationProblem({
			fromStateCode: stateOf.get(fromId),
			toStateCode: stateOf.get(toId),
			fromGstin: sender?.gstin ?? null,
			toGstin: receiver?.gstin ?? null,
		});
		if (problem) throw refuse(problem);
		return { sender, receiver };
	}

	/** Dispatch: the layers leave with the pieces, the documents are numbered, and the books move. */
	private async dispatch(
		transfer: StockTransfer,
		by: string | null,
		now: Date,
		context: TransactionContext,
	): Promise<StockTransfer> {
		const at = now.toISOString();
		const threshold = await this.eWayBillLimitFor(transfer, istDay(now));
		const all = await this.locations.list();
		const outlook = await this.dispatchOutlook(transfer, all, now, context);
		const blockers = dispatchBlockers({
			lines: transfer.lines,
			sealNumber: transfer.sealNumber,
			ewayBillNeeded: aboveEWayBillLimit(outlook.ewayValueINR, threshold),
			ewayBillNumber: transfer.ewayBillNumber,
			ewayBillMadeAt: transfer.ewayBillMadeAt,
			ewayBillValidUntil: transfer.ewayBillValidUntil,
			now: at,
		});
		if (blockers.length) throw refuse(`transfer_cannot_dispatch:${blockers.join(',')}`);
		const fallback = await this.defaultLocation();
		const hsnNow = await this.hsnNow(transfer);
		const lines: TransferLine[] = [];
		for (const line of transfer.lines) {
			// Read in this step, so a second line of the same item finds what the first one left.
			const open = await this.layersAt(line.variantId, transfer.fromLocationId, fallback, context);
			const draw = fifoDraw(open, line.quantity, line.soldBy);
			if (draw.uncosted > 0) throw conflict(`cost_layers_missing:${line.sku}`);
			for (const part of draw.parts) await this.stock.consumeLayer(part.layerId, part.quantity, context);
			const drawn = draw.parts.map((part) => ({
				...part,
				receivedAt: (open.find((l) => l.id === part.layerId) as InventoryCostLayer).receivedAt,
			}));
			await this.takeAt(transfer, line, () =>
				this.stock.move(
					{
						variantId: line.variantId,
						productId: line.productId,
						quantityDelta: -line.quantity,
						heldDelta: 0,
						reservedDelta: -line.quantity,
						source: 'transfer',
						reasonCode: 'transfer_out',
						note: null,
						referenceType: 'stockTransfer',
						referenceId: transfer.id,
						referenceNumber: transfer.number,
						actorUserId: by,
						approverUserId: null,
						at,
						locationId: transfer.fromLocationId,
						guardLocation: true,
					},
					context,
				),
			);
			lines.push({ ...line, hsn: hsnNow(line), drawn, valueINR: drawnValueINR(drawn) });
		}
		const valueINR = Math.round(lines.reduce((sum, l) => sum + (l.valueINR as number) * 100, 0)) / 100;
		const { sender, receiver } = await this.registrations(all, transfer.fromLocationId, transfer.toLocationId);
		const crossGstin = !!sender && !!receiver && sender.gstin !== receiver.gstin;
		let invoice: StockTransfer['branchInvoice'] = null;
		let challanNumber: string | null = null;
		if (crossGstin) {
			const built = branchInvoice(
				lines.map(({ lineId, sku, hsn, quantity, valueINR }) => ({
					lineId,
					sku,
					hsn,
					quantity,
					valueINR: valueINR as number,
				})),
				gstinsInOneState(sender.gstin, receiver.gstin),
				istDay(now),
				await hsnRates(this.templates),
			);
			const problem = built.problems[0];
			if (problem) throw refuse(`transfer_${problem.problem}:${problem.sku}`);
			// Judged once more on the invoice itself: two lines of one item draw on the same cost layers, which the outlook
			// reads for each line as if it left alone.
			if (aboveEWayBillLimit(transferConsignmentINR({ valueINR }, built), threshold) && !transfer.ewayBillNumber)
				throw refuse('transfer_cannot_dispatch:eway_bill_missing');
			invoice = {
				number: await this.numbers.issue(
					'taxInvoice',
					{ date: now, gstRegistrationId: sender.id, holder: { kind: 'transfer', id: transfer.id }, by },
					context,
				),
				date: istDay(now),
				fromGstin: sender.gstin,
				toGstin: receiver.gstin,
				taxableINR: built.taxableINR,
				igstINR: built.igstINR,
				cgstINR: built.cgstINR,
				sgstINR: built.sgstINR,
				totalINR: built.totalINR,
				ratePercent: oneRate(built.lines),
				// Kept as issued: the paper and the returns read the rates of this day, whatever the rate list says later.
				lines: built.lines.map(({ lineId, ratePercent, igstINR, cgstINR, sgstINR }) => ({
					lineId,
					ratePercent,
					igstINR,
					cgstINR,
					sgstINR,
				})),
			};
		} else {
			// One DC series (owner, 23 Dec 2026, "Fix both"): the challan is numbered in the Delivery challan series of the
			// registration the sending location falls under (its own, else the home registration), counter
			// DC@<registration>, the counter order parcels and purchase returns under that GSTIN take. Before, a location
			// with no registration of its own counted on the unscoped DC counter. Numbers issued before keep theirs.
			const series = await this.gst.registrationIdAt(transfer.fromLocationId);
			challanNumber = await this.numbers.issue(
				'deliveryChallan',
				{ date: now, gstRegistrationId: series, holder: { kind: 'transfer', id: transfer.id }, by },
				context,
			);
		}
		const voucher = await this.post(
			transfer,
			transferDispatchPosting({
				crossGstin,
				costINR: valueINR,
				igstINR: invoice?.igstINR ?? 0,
				cgstINR: invoice?.cgstINR ?? 0,
				sgstINR: invoice?.sgstINR ?? 0,
			}),
			'dispatch',
			now,
			by,
			context,
		);
		return {
			...this.step(transfer, 'in_transit', by, at),
			lines,
			valueINR,
			crossGstin,
			branchInvoice: invoice,
			challanNumber,
			voucherIds: [...transfer.voucherIds, voucher.id],
		};
	}

	private post(
		transfer: StockTransfer,
		rows: readonly TransferPostingRow[],
		step: 'dispatch' | 'receive',
		now: Date,
		by: string | null,
		context: TransactionContext,
	) {
		return this.ledger.post(
			{
				date: istDay(now),
				narration: `Stock transfer ${transfer.number} · ${step === 'dispatch' ? 'dispatched' : 'received'}`,
				lines: rows.map((row) => ({
					ledger: { role: row.role },
					locationId: row.at === 'sender' ? transfer.fromLocationId : transfer.toLocationId,
					...(row.debitPaise !== undefined ? { debitPaise: row.debitPaise } : {}),
					...(row.creditPaise !== undefined ? { creditPaise: row.creditPaise } : {}),
				})),
				source: { type: 'stockTransfer', id: transfer.id, number: transfer.number },
				idempotencyKey: `stockTransfer:${transfer.id}:${step}`,
			},
			context,
			by,
		);
	}

	/** N6: count what arrived; what is short becomes a carrier claim or a transit loss, damaged pieces are held. */
	async receive(
		id: string,
		write: TransferReceiveWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<StockTransfer> {
		const scope = await this.scope(principal);
		const at = now.toISOString();
		return this.tx.withTransaction(async (context) => {
			const transfer = await this.get(id, context);
			if (!this.inReach(scope, transfer.toLocationId))
				throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
			if (transfer.status !== 'in_transit') throw conflict('transfer_not_in_transit');
			const counted = new Map(write.lines.map((l) => [l.lineId, l]));
			const lines: TransferLine[] = [];
			const lost: Parameters<typeof transitLossInputTax>[0][number][] = [];
			let short = false;
			const hsnNow = await this.hsnNow(transfer);
			// The layers the pieces left, for the purchase entry and line each was bought on. Copied to the layers made here
			// and kept as they are on purpose: a posted entry's lines never change, so the copy can't fall behind.
			const left = await this.layers.layersByIds(
				transfer.lines.flatMap((line) => line.drawn.map((part) => part.layerId)),
				context,
			);
			const bought = new Map(left.map((layer) => [layer.id, boughtOnLine(layer)]));
			for (const line of transfer.lines) {
				const count = counted.get(line.lineId);
				if (!count) throw refuse(`transfer_count_missing:${line.sku}`);
				if (count.arrived > line.quantity || count.damaged > count.arrived)
					throw refuse(`transfer_count_wrong:${line.sku}`);
				short ||= count.arrived < line.quantity;
				const split = splitArrived(line.drawn, count.arrived);
				lost.push({
					sku: line.sku,
					// The code now, else the one it left with; the line itself stays as its challan printed it.
					hsn: hsnNow(line) ?? line.hsn,
					shortQuantity: line.quantity - count.arrived,
					shortValueINR: split.shortValueINR,
					short: split.short,
				});
				for (const part of split.arrived)
					await this.layers.createLayer(
						{
							id: `layer_${randomUUID()}`,
							variantId: line.variantId,
							purchaseInvoiceId: bought.get(part.layerId)?.purchaseInvoiceId ?? null,
							entryLineId: bought.get(part.layerId)?.entryLineId ?? null,
							sourceType: 'transfer',
							sourceLineId: line.lineId,
							sourceNumber: transfer.number,
							unitCostINR: part.unitCostINR,
							quantityReceived: part.quantity,
							quantityRemaining: part.quantity,
							receivedAt: part.receivedAt,
							createdAt: at,
							locationId: transfer.toLocationId,
							inputTaxRatePct: part.inputTaxRatePct ?? null,
						},
						context,
					);
				let holdId: string | null = null;
				if (count.arrived > 0) {
					await this.stock.move(
						{
							variantId: line.variantId,
							productId: line.productId,
							quantityDelta: count.arrived,
							heldDelta: count.damaged,
							source: 'transfer',
							reasonCode: 'transfer_in',
							note: count.note || null,
							referenceType: 'stockTransfer',
							referenceId: transfer.id,
							referenceNumber: transfer.number,
							actorUserId: scope.userId,
							approverUserId: null,
							at,
							locationId: transfer.toLocationId,
						},
						context,
					);
				}
				if (count.damaged > 0) {
					holdId = `hold_${randomUUID()}`;
					await this.holds.save(
						{
							id: holdId,
							variantId: line.variantId,
							productId: line.productId,
							quantity: count.damaged,
							reason: 'damaged',
							note: `Arrived damaged on ${transfer.number}${count.note ? `: ${count.note}` : ''}`,
							since: at,
							byId: scope.userId,
							status: 'open',
							closedAt: null,
							closedBy: null,
							entryId: null,
							// Held where they arrived (brief "Locations, refunds and money from abroad" §2).
							locationId: transfer.toLocationId,
						},
						context,
					);
				}
				lines.push({ ...line, arrived: count.arrived, damaged: count.damaged, note: count.note, holdId });
			}
			// Within one GSTIN, pieces lost on the way take back the input tax claimed when they were bought (s.17(5)(h));
			// across GSTINs the receiver never took credit on them.
			const lostTax = transfer.crossGstin
				? { taxINR: 0, problems: [] }
				: transitLossInputTax(lost, await hsnRates(this.templates), istDay(now));
			const unpriced = lostTax.problems[0];
			if (unpriced) throw refuse(`transfer_${unpriced.problem}:${unpriced.sku}`);
			const voucher = await this.post(
				transfer,
				[
					...transferReceivePosting({
						crossGstin: transfer.crossGstin,
						costINR: transfer.valueINR,
						arrivedCostINR: arrivedCostINR(lines),
						igstINR: transfer.branchInvoice?.igstINR ?? 0,
						cgstINR: transfer.branchInvoice?.cgstINR ?? 0,
						sgstINR: transfer.branchInvoice?.sgstINR ?? 0,
						short: write.short,
					}),
					...inputTaxReversalPosting(lostTax.taxINR).map((row) => ({ ...row, at: 'receiver' as const })),
				],
				'receive',
				now,
				scope.userId,
				context,
			);
			const received: StockTransfer = {
				...this.step(transfer, short ? 'received_short' : 'received', scope.userId, at),
				lines,
				short: short ? write.short : null,
				shortValueINR: Math.round(lost.reduce((sum, l) => sum + l.shortValueINR * 100, 0)) / 100,
				lostInputTax: inputTaxHalves(lostTax.taxINR),
				voucherIds: [...transfer.voucherIds, voucher.id],
			};
			const saved = await this.save(received, write.version, context);
			await this.log(scope.userId, 'transfer.receive', saved, context);
			return saved;
		});
	}

	/** B7-ED5: the numbers of a turned-round transfer's dispatch entry and of the entry that reversed it. */
	private async undoEntries(transfer: StockTransfer): Promise<NonNullable<TransferView['entries']>> {
		const [dispatch, undo] = await Promise.all([
			this.ledger.voucherByKey(`stockTransfer:${transfer.id}:dispatch`),
			this.ledger.voucherByKey(`stockTransfer:${transfer.id}:undo`),
		]);
		return { dispatch: dispatch?.number ?? null, undo: undo?.number ?? null };
	}

	private rowOf(transfer: StockTransfer, all: readonly Location[]): TransferRow {
		const name = (id: string) => all.find((l) => l.id === id)?.name ?? id;
		return {
			...transfer,
			fromName: name(transfer.fromLocationId),
			toName: name(transfer.toLocationId),
			pieces: transfer.lines.reduce((sum, l) => sum + (l.soldBy === 'metre' ? 1 : l.quantity), 0),
			carrierClaim: carrierClaimOf(transfer),
		};
	}

	/** N3: transfers to or from the locations in reach. */
	async list(query: TransferListQuery, principal: AuthenticatedPrincipal | undefined): Promise<TransferList> {
		const scope = await this.scope(principal);
		const [page, all] = await Promise.all([
			// A read: transfers to or from every location the person may see, look-only ones included.
			this.repo.list({ ...query, locationIds: seeListOr(principal, scope.all ? null : [...scope.ids]) }),
			this.locations.list(),
		]);
		return { items: page.items.map((t) => this.rowOf(t, all)), total: page.total, counts: page.counts };
	}

	/** N4–N6: a transfer and what this person may do with it now. */
	async view(id: string, principal: AuthenticatedPrincipal | undefined): Promise<TransferView> {
		const scope = await this.scope(principal);
		const transfer = await this.get(id);
		const sender = this.inReach(scope, transfer.fromLocationId);
		const receiver = this.inReach(scope, transfer.toLocationId);
		// Someone who may only look at one of its ends opens it and is offered no step (sender and receiver are false).
		if (!sender && !receiver && !this.sees(principal, transfer))
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		const manage = !!principal?.permissions.includes('transfer.manage');
		const open = transfer.status === 'requested' || transfer.status === 'packing';
		const back = manage && receiver && (transfer.status === 'received' || transfer.status === 'received_short');
		const all = await this.locations.list();
		const row = this.rowOf(transfer, all);
		const now = new Date();
		const ewayBillFromINR = await this.eWayBillLimitFor(transfer, istDay(now));
		const outlook = open ? await this.dispatchOutlook(transfer, all, now) : null;
		return {
			...row,
			// Before Dispatch the document isn't made yet: say which it will be, as the send pop-up does, and the value its
			// e-way bill is judged on (browser check, 1 Dec).
			...outlook,
			...(back ? { back: await this.backOffer(transfer, now) } : {}),
			...(transfer.undo ? { entries: await this.undoEntries(transfer) } : {}),
			may: {
				decide: manage && sender && transfer.status === 'requested',
				pack: manage && sender && transfer.status === 'packing',
				receive: manage && receiver && transfer.status === 'in_transit',
				cancel: manage && open,
				ewayBill: manage && sender && transfer.status === 'in_transit' && !transfer.ewayBillNumber,
				undo: manage && sender && transfer.status === 'in_transit',
				back,
				claim: !!row.carrierClaim?.amountINR && receiver && !!principal?.permissions.includes('accounts.post'),
			},
			ewayBillFromINR,
			ewayBillNeeded: aboveEWayBillLimit(
				outlook?.ewayValueINR ?? transferConsignmentINR(transfer, transfer.branchInvoice),
				ewayBillFromINR,
			),
			asOf: now.toISOString(),
			estimatedValueINR: open ? await this.estimate(transfer) : transfer.valueINR,
		};
	}

	/** N1: each item's stock at each location in view, the location the chip is on first; what is on the way. */
	async stockByLocation(
		query: LocationStockQuery,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<LocationStockView> {
		const scope = await this.reach.scope(principal);
		const all = (await this.locations.list()).filter((l) => l.active);
		const here = scope.current && all.some((l) => l.id === scope.current) ? scope.current : null;
		const ordered = [...all].sort((a, b) => Number(b.id === here) - Number(a.id === here));
		const page = await this.items.list({
			...(query.search ? { q: query.search } : {}),
			filter: query.chip,
			page: query.page,
			pageSize: query.pageSize,
			olderThan: now.toISOString(),
		});
		const ids = page.items.map((i) => i.variantId);
		const [rows, moving, ewayBillFromINR] = await Promise.all([
			this.stock.locationStock(ids),
			this.repo.inTransit(ids),
			// No one movement here: Rule 138's general limit today.
			this.edocs ? this.edocs.eWayBillLimit(istDay(now), null, null) : null,
		]);
		return {
			here,
			locations: ordered.map((l) => ({
				id: l.id,
				name: l.name,
				stateCode: l.stateCode,
				gstRegistrationId: l.gstRegistrationId,
				store: l.store,
			})),
			reach: ordered.filter((l) => scope.all || scope.ids.includes(l.id)).map((l) => l.id),
			ewayBillFromINR,
			items: page.items.map((item) => {
				const byLocation: Record<string, { onHand: number; free: number }> = {};
				for (const location of ordered) {
					const row = rows.find((r) => r.variantId === item.variantId && r.locationId === location.id);
					byLocation[location.id] = { onHand: row?.onHand ?? 0, free: freeOf(row) };
				}
				const inTransit = moving[item.variantId] ?? 0;
				return {
					variantId: item.variantId,
					productId: item.productId,
					sku: item.sku,
					title: [item.title['en'] ?? Object.values(item.title)[0] ?? item.sku, item.optionsLabel]
						.filter(Boolean)
						.join(' · '),
					soldBy: item.soldBy,
					byLocation,
					inTransit,
					total: Object.values(byLocation).reduce((sum, v) => sum + v.onHand, 0) + inTransit,
				};
			}),
			total: page.total,
		};
	}

	/** N7, N8: the delivery challan, or the branch invoice to another GSTIN, once the transfer has left. */
	async print(
		id: string,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<{ bytes: Uint8Array; fileName: string }> {
		const scope = await this.scope(principal);
		const transfer = await this.get(id);
		if (
			!this.inReach(scope, transfer.fromLocationId) &&
			!this.inReach(scope, transfer.toLocationId) &&
			!this.sees(principal, transfer)
		)
			throw new ForbiddenException(accountsRefusal('location_out_of_scope'));
		if (!transfer.challanNumber && !transfer.branchInvoice) throw conflict('transfer_not_dispatched');
		// Both places as they were when the goods left: the paper that travelled says so, and so does every reprint.
		const leftAt = transferLeftAt(transfer);
		const all = await this.locations.list();
		const asItWas = async (place: string) =>
			(await this.locations.versionAt?.(place, leftAt)) ?? (all.find((l) => l.id === place) as Location);
		const [from, to] = [await asItWas(transfer.fromLocationId), await asItWas(transfer.toLocationId)];
		// Locations brief §9b: the sender is the supplier (its own details and GST registration).
		const seller = await this.formats.sellerOf({
			doc: transfer.branchInvoice ? 'taxInvoice' : 'deliveryChallan',
			id: transfer.id,
			locationId: transfer.fromLocationId,
			issuedAt: leftAt,
		});
		const data = transferDocument(transfer, seller, from, to, await hsnRates(this.templates));
		const bytes = await this.formats.renderActive(data.doc, data);
		return { bytes, fileName: `${data.number.replace(/\//g, '-')}.pdf` };
	}
}
