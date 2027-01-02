import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
	ServiceUnavailableException,
} from '@nestjs/common';
import {
	EDocument,
	type EWayBillActions,
	type EWayBillActionsQuery,
	type EWayBillCancelWrite,
	type EWayBillClosedWhy,
	type EWayBillEnding,
	type EWayBillExtendWrite,
	type EWayBillPartB,
	type EWayBillPartBWrite,
	type EWayBillPath,
} from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	EDocRefusedError,
	EDocUnavailableError,
	eWayBillActionsAt,
	type EDocRepository,
	type EDocumentChange,
	type EWayBillGateway,
	type MediaAssetRepository,
	type StoragePort,
	type TransactionManagerPort,
	type TransferRepository,
} from '@saha-textile/core-domain';

import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { datePersonOf } from '../date-rules/date-person';
import { DateRulesService } from '../date-rules/date-rules.service';
import { extendedValidityFacts, partBValidityFacts } from '../date-rules/records-order-papers';
import {
	ADMIN_ORDER_REPOSITORY,
	EDOC_REPOSITORY,
	MEDIA_ASSET_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
	TRANSFER_REPOSITORY,
} from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { EDocsService } from './edocs.service';

type Action = 'partB' | 'extend' | 'cancel';
interface Link {
	gstin: string;
	path: EWayBillPath;
	gateway: EWayBillGateway;
}
const refuse = (code: string) => new ConflictException(accountsRefusal(code));
const HOUR = 3_600_000;
/**
 * Goods still on their way: an order not yet delivered (nor cancelled, nor ended with every parcel come back or lost),
 * a transfer not yet received.
 */
const ORDER_DONE = new Set(['delivered', 'not_delivered', 'cancelled']);
/** Who made the change; a call with nobody signed in is the system's. */
const byOf = (principal: AuthenticatedPrincipal | undefined) => principal?.userId ?? 'system';
/** The connection's own codes keep the adapter's spelling ("others"). */
const govReason = <T extends string>(reason: T) => (reason === 'other' ? 'others' : reason) as Exclude<T, 'other'>;

/**
 * E-way bill actions brief (P6Yw7mXHGqsZ3xBTYyYRdm, approved 30 Nov 2026): Update vehicle, Extend and Cancel on an
 * e-way bill after it was made, for orders and branch transfers. Connected, each is sent to the e-way bill system and
 * its answer saved; by hand (EB-D2), it is saved as the portal now shows it. Either way the activity log, and the
 * order or transfer holding the bill's copy (EB-D4), hear of it.
 */
@Injectable()
export class EWayBillActionsService {
	constructor(
		@Inject(EDOC_REPOSITORY)
		private readonly repo: Pick<
			EDocRepository,
			'findActive' | 'findActiveByOrder' | 'findById' | 'change' | 'eWayBillsEnding'
		>,
		@Inject(EDocsService) private readonly edocs: Pick<EDocsService, 'automatic' | 'log' | 'eWayBillChanged'>,
		@Inject(DateRulesService) private readonly dates: Pick<DateRulesService, 'check'>,
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort,
		@Optional()
		@Inject(MEDIA_ASSET_REPOSITORY)
		private readonly media: Pick<MediaAssetRepository, 'findManyByIds'> | null = null,
		@Optional() @Inject(STORAGE_PORT) private readonly storage: Pick<StoragePort, 'getUrl'> | null = null,
		@Optional()
		@Inject(ADMIN_ORDER_REPOSITORY)
		private readonly orders: Pick<AdminOrderRepository, 'findById'> | null = null,
		@Optional()
		@Inject(TRANSFER_REPOSITORY)
		private readonly transfers: Pick<TransferRepository, 'get'> | null = null,
	) {}

	/**
	 * EW5: the E-way bills list's warning. Bills ending within a day, or ended less than 8 hours ago (still extendable),
	 * whose goods are still on their way: the order isn't delivered, the transfer isn't received.
	 */
	async ending(now = new Date()): Promise<EWayBillEnding[]> {
		const from = new Date(now.getTime() - 8 * HOUR).toISOString();
		const to = new Date(now.getTime() + 24 * HOUR).toISOString();
		const found: EWayBillEnding[] = [];
		for (const document of await this.repo.eWayBillsEnding(from, to, 50)) {
			if (document.orderId) {
				const order = await this.orders?.findById(document.orderId);
				if (order && !ORDER_DONE.has(order.status))
					found.push({ document, orderNumber: order.orderNumber, transferId: null, transferNumber: null });
			} else {
				const transfer = await this.transfers?.get(document.documentId);
				if (transfer?.status === 'in_transit')
					found.push({
						document,
						orderNumber: null,
						transferId: transfer.id,
						transferNumber: transfer.number,
					});
			}
		}
		return found;
	}

	/** EW1: an order's or transfer's active e-way bill with what can be done with it now; null when it has none. */
	async actionsFor(
		query: EWayBillActionsQuery,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<EWayBillActions | null> {
		const doc = query.orderId
			? await this.repo.findActiveByOrder('eWayBill', query.orderId)
			: await this.repo.findActive('eWayBill', query.transferId as string);
		return doc ? this.view(doc, principal, now) : null;
	}

	private async view(
		doc: EDocument,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<EWayBillActions> {
		const at = eWayBillActionsAt(doc, now.toISOString());
		const may = (permission: string) => !!principal?.permissions.includes(permission);
		const gate = <T extends { open: boolean; why: EWayBillActions['partB']['why'] }>(
			state: T,
			permitted: boolean,
		): T => (state.open && !permitted ? { ...state, open: false, why: 'notPermitted' } : state);
		return {
			document: doc,
			connected: !!(await this.edocs.automatic('eWayBill')),
			partB: gate(at.partB, may('edocs.generate')),
			extend: gate(at.extend, may('edocs.generate')),
			cancel: gate(at.cancel, may('edocs.cancel')),
			pdfUrl: await this.pdfUrl(doc.portalPdfId),
		};
	}

	/** Print e-way bill: the portal's PDF kept with the bill, as a link the browser opens. */
	private async pdfUrl(assetId: string | null): Promise<string | null> {
		if (!assetId || !this.media || !this.storage) return null;
		const [asset] = await this.media.findManyByIds([assetId]);
		return asset?.originalStorageKey ? this.storage.getUrl(asset.originalStorageKey) : null;
	}

	/** The active e-way bill behind an action, refused in words when the action isn't open now. */
	private async open(id: string, action: Action, now: Date): Promise<EDocument> {
		const doc = await this.repo.findById(id);
		if (!doc || doc.kind !== 'eWayBill' || !doc.ewbNumber)
			throw new NotFoundException(accountsRefusal('ewb_not_found'));
		const state = eWayBillActionsAt(doc, now.toISOString())[action];
		if (!state.open) throw refuse(`ewb_${action}_closed:${state.why as EWayBillClosedWhy}`);
		return doc;
	}

	/** Connected and not saved by hand: the e-way bill gateway to send to; by hand: none; neither: refused. */
	private async connection(byHand: boolean): Promise<Link | null> {
		if (byHand) return null;
		const found = await this.edocs.automatic('eWayBill');
		if (!found || found.gateway.kind !== 'eWayBill') throw refuse('ewb_by_hand_needed');
		return { gstin: found.gstin, path: found.path as EWayBillPath, gateway: found.gateway.gateway };
	}

	/** Sends one call, logging it either way; a refusal keeps the system's words, an outage asks for the by-hand pop-up. */
	private async send<T>(doc: EDocument, action: Action, by: string, link: Link, call: () => Promise<T>): Promise<T> {
		const started = Date.now();
		try {
			const answer = await call();
			await this.logged(doc, action, by, link.path, true, null, null, Date.now() - started);
			return answer;
		} catch (error) {
			const refused = error instanceof EDocRefusedError;
			const code = refused ? error.code : error instanceof EDocUnavailableError ? 'unavailable' : 'error';
			const message = error instanceof Error ? error.message.slice(0, 300) : 'error';
			await this.logged(doc, action, by, link.path, false, code, message, Date.now() - started);
			if (refused) throw refuse(`ewb_refused:${message}`);
			throw new ServiceUnavailableException(accountsRefusal('edoc_unavailable'));
		}
	}

	private logged(
		doc: EDocument,
		action: Action,
		by: string,
		path: EWayBillPath,
		ok: boolean,
		code: string | null,
		message: string | null,
		durationMs: number | null,
	) {
		return this.edocs.log({
			gstin: doc.gstin,
			path,
			action,
			documentNumber: doc.documentNumber,
			ok,
			code,
			message,
			durationMs,
			by,
		});
	}

	/**
	 * Saves what the action changed, logs a by-hand change, and tells the order or transfer holding its copy, all in one
	 * step: a cancelled bill is never still on an order that could then leave with it. The bill was
	 * read before the e-way bill system answered, which takes seconds, so only the action's own fields are written: a
	 * vehicle change and an extension at one moment both stay. A bill cancelled meanwhile stays cancelled. The system's
	 * answer to a step that isn't saved stays in the activity log, and is then saved by hand.
	 */
	private async saved(
		doc: EDocument,
		change: EDocumentChange,
		action: Action,
		write: { byHand: boolean; remark: string; reason: string },
		by: string,
		now: Date,
		principal: AuthenticatedPrincipal | undefined,
		where: { place: string | null; remainingKm: number | null },
	): Promise<EWayBillActions> {
		// The whole is judged first, so nothing is stored that the record can't be read back with.
		EDocument.parse({
			...doc,
			...change,
			...(change.partB ? { partB: { distanceKm: 0, ...doc.partB, ...change.partB } } : {}),
		});
		const next = await this.transactions.withTransaction(async () => {
			const changed = await this.repo.change(doc.id, change);
			if (!changed) throw refuse(`ewb_${action}_closed:cancelled`);
			if (write.byHand) await this.logged(doc, action, by, 'manual', true, null, null, null);
			const part = changed.partB;
			await this.edocs.eWayBillChanged({
				orderId: changed.orderId,
				transferId: changed.orderId ? null : changed.documentId,
				action,
				ewbNumber: changed.ewbNumber as string,
				validUntil: changed.status === 'cancelled' ? null : changed.validUntil,
				vehicleOrDocumentNo: part ? (part.vehicleNo ?? part.transportDocNo) : null,
				...where,
				reason: write.reason,
				remark: write.remark,
				byHand: write.byHand,
				by,
				at: now.toISOString(),
			});
			return changed;
		});
		return this.view(next, principal, now);
	}

	/** The day on the carrier's own paper, by rail, air or sea: never after today. Nothing by road, or held on the way. */
	private async refusePaperDay(
		{ transportDocDate }: EWayBillPartB,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		if (transportDocDate)
			await this.dates.check('eWayBill.transportDocDate', transportDocDate, {
				person: datePersonOf(principal),
				now,
			});
	}

	/** The validity the portal shows after a change: never before the bill was made; an extension's, past the one it had. */
	private async refuseValidity(
		doc: EDocument,
		action: 'partB' | 'extend',
		validUntil: string | undefined,
		principal: AuthenticatedPrincipal | undefined,
		now: Date,
	): Promise<void> {
		if (!validUntil) return;
		const how = { person: datePersonOf(principal), now, path: 'validUntil' };
		if (action === 'extend')
			await this.dates.check('eWayBill.extendedUntil', validUntil, {
				...how,
				record: extendedValidityFacts(doc),
			});
		else
			await this.dates.check('eWayBill.partBValidUntil', validUntil, {
				...how,
				record: partBValidityFacts(doc),
				saved: doc.validUntil,
			});
	}

	/** EW2: a new vehicle or transport document, from a place; the validity changes only if the system or portal says. */
	async partB(
		id: string,
		write: EWayBillPartBWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<EWayBillActions> {
		const by = byOf(principal);
		const doc = await this.open(id, 'partB', now);
		const partB: EWayBillPartB = {
			mode: write.mode,
			vehicleNo: write.mode === 'road' ? write.vehicleNo : null,
			vehicleType: doc.partB?.vehicleType ?? 'regular',
			transporterId: doc.partB?.transporterId ?? null,
			transporterName: doc.partB?.transporterName ?? null,
			transportDocNo: write.mode === 'road' ? null : write.transportDocNo,
			transportDocDate: write.mode === 'road' ? null : write.transportDocDate,
			distanceKm: doc.partB?.distanceKm ?? 0,
		};
		await this.refusePaperDay(partB, principal, now);
		await this.refuseValidity(doc, 'partB', write.validUntil, principal, now);
		const link = await this.connection(write.byHand);
		const answer = link
			? await this.send(doc, 'partB', by, link, () =>
					link.gateway.updatePartB(link.gstin, doc.ewbNumber as string, {
						partB,
						fromPlace: write.fromPlace,
						fromStateCode: write.fromStateCode,
						reason: govReason(write.reason),
						remark: write.remark,
					}),
				)
			: null;
		// The goods and how far they go are the bill's own: an extension saved meanwhile keeps its distance and validity.
		const { mode, vehicleNo, transportDocNo, transportDocDate } = partB;
		const change: EDocumentChange = {
			partB: { mode, vehicleNo, transportDocNo, transportDocDate },
			validUntil: answer?.validUntil ?? write.validUntil,
			portalPdfId: write.portalPdfId ?? undefined,
		};
		return this.saved(doc, change, 'partB', write, by, now, principal, {
			place: write.fromPlace,
			remainingKm: null,
		});
	}

	/** EW3: a longer validity, from where the goods are now; by hand the portal's new date, connected the system's. */
	async extend(
		id: string,
		write: EWayBillExtendWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<EWayBillActions> {
		const by = byOf(principal);
		const doc = await this.open(id, 'extend', now);
		const moving = write.goods === 'moving';
		const partB: EWayBillPartB = {
			mode: moving ? write.mode : 'inTransit',
			vehicleNo: moving && write.mode === 'road' ? write.vehicleNo : null,
			vehicleType: doc.partB?.vehicleType ?? 'regular',
			transporterId: doc.partB?.transporterId ?? null,
			transporterName: doc.partB?.transporterName ?? null,
			transportDocNo: moving && write.mode !== 'road' ? write.transportDocNo : null,
			transportDocDate: moving && write.mode !== 'road' ? write.transportDocDate : null,
			distanceKm: write.remainingKm,
		};
		await this.refusePaperDay(partB, principal, now);
		await this.refuseValidity(doc, 'extend', write.validUntil, principal, now);
		const link = await this.connection(write.byHand);
		const answer = link
			? await this.send(doc, 'extend', by, link, () =>
					link.gateway.extend(link.gstin, doc.ewbNumber as string, {
						partB,
						fromPlace: write.place,
						fromStateCode: write.stateCode,
						fromPin: write.pin,
						remainingKm: write.remainingKm,
						reason: govReason(write.reason),
						remark: write.remark,
					}),
				)
			: null;
		if (!answer && !write.validUntil) throw new BadRequestException(accountsRefusal('valid_until_needed'));
		const { mode, vehicleNo, transportDocNo, transportDocDate, distanceKm } = partB;
		const change: EDocumentChange = {
			partB: { mode, vehicleNo, transportDocNo, transportDocDate, distanceKm },
			validUntil: answer ? answer.validUntil : write.validUntil,
			portalPdfId: write.portalPdfId ?? undefined,
		};
		return this.saved(doc, change, 'extend', write, by, now, principal, {
			place: write.place,
			remainingKm: write.remainingKm,
		});
	}

	/** EW4: cancelled within 24 hours; the number is never used again, and the order or transfer needs a new one. */
	async cancel(
		id: string,
		write: EWayBillCancelWrite,
		principal: AuthenticatedPrincipal | undefined,
		now = new Date(),
	): Promise<EWayBillActions> {
		const by = byOf(principal);
		const doc = await this.open(id, 'cancel', now);
		const link = await this.connection(write.byHand);
		if (link)
			await this.send(doc, 'cancel', by, link, () =>
				link.gateway.cancel(link.gstin, doc.ewbNumber as string, write.reason, write.remark),
			);
		const change: EDocumentChange = {
			status: 'cancelled',
			cancellation: { reason: write.reason, remark: write.remark, at: now.toISOString(), by },
		};
		return this.saved(doc, change, 'cancel', write, by, now, principal, { place: null, remainingKm: null });
	}
}
