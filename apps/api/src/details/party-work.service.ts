import { Inject, Injectable } from '@nestjs/common';
import type { DetailChange, DetailChangeQuery, DetailOpenWork, Order, PurchaseOrder } from '@saha-textile/contracts';
import {
	type AdminOrderRepository,
	billedAddressOf,
	defaultStockLocation,
	type DetailPapersPort,
	type LocationRepository,
	orderForBuyer,
	type PartyFields,
	type PartyOnRecord,
	type PurchaseOrderRepository,
	type PurchaseReturnRepository,
	type ShippingRuleRepository,
	supplierOnPaper,
	type TransactionContext,
} from '@saha-textile/core-domain';

import {
	ADMIN_ORDER_REPOSITORY,
	DETAIL_PAPERS,
	LOCATION_REPOSITORY,
	PURCHASE_ORDER_REPOSITORY,
	PURCHASE_RETURN_REPOSITORY,
	SHIPPING_RULE_REPOSITORY,
} from '../infra/tokens';
import { shippingSettingsOf } from '../shipping/home-country';

/** A business's or a supplier's details before a save and after it. */
export interface PartyChange {
	was: PartyOnRecord;
	is: PartyOnRecord;
	change: Pick<DetailChange, 'take' | 'leave' | 'sendAgain'>;
	by: string | null;
	at: string;
}

/** The papers to a supplier that aren't sent. */
interface PaperStore<Paper> {
	findById(id: string, context: TransactionContext): Promise<Paper | null>;
	save(paper: Paper, version: number, context: TransactionContext): Promise<number>;
}

/** What took the new details, by number; empty lists are left out of the edit log. */
type Settled = Partial<Record<'took' | 'kept' | 'toSendAgain', string[]>>;

/**
 * The open work of a business or a supplier whose details change ("When a detail changes", approved 31 Dec 2026,
 * pictures 6 and 7): its orders without an invoice, and the purchase orders and returns not sent to it yet. An order keeps
 * its buyer as it was placed, so it takes the new details only where it was ticked. A draft prints the record as it is
 * today, so the ones left out keep the details from before, as a sent paper does.
 */
@Injectable()
export class PartyWorkService {
	constructor(
		@Inject(DETAIL_PAPERS) private readonly papers: Pick<DetailPapersPort, 'openWork'>,
		@Inject(ADMIN_ORDER_REPOSITORY) private readonly orders: Pick<AdminOrderRepository, 'findById' | 'update'>,
		@Inject(PURCHASE_ORDER_REPOSITORY)
		private readonly purchaseOrders: Pick<PurchaseOrderRepository, 'findById' | 'save'>,
		@Inject(PURCHASE_RETURN_REPOSITORY)
		private readonly purchaseReturns: Pick<PurchaseReturnRepository, 'findById' | 'save'>,
		@Inject(LOCATION_REPOSITORY) private readonly locations: Pick<LocationRepository, 'list'>,
		@Inject(SHIPPING_RULE_REPOSITORY) private readonly shippingRules: Pick<ShippingRuleRepository, 'getSettings'>,
	) {}

	/** Whether the save has to say what takes the new details. */
	async any(partyId: string, context?: TransactionContext): Promise<boolean> {
		const { work } = await this.papers.openWork(partyId, context);
		return work.length > 0;
	}

	/** The open work as the window lists it, and which orders' tax becomes IGST by the new State or GSTIN. */
	async list(
		partyId: string,
		was: PartyFields,
		{ stateCode = was.stateCode, registered = !!was.gstin }: Pick<DetailChangeQuery, 'stateCode' | 'registered'>,
	): Promise<{ work: DetailOpenWork[]; sent: DetailOpenWork[] }> {
		const { work, sent } = await this.papers.openWork(partyId);
		const moves = stateCode !== was.stateCode || registered !== !!was.gstin;
		// Only whether the buyer has a GSTIN counts here, not which.
		const is = { ...was, stateCode, gstin: registered ? (was.gstin ?? stateCode) : null };
		const igst = moves ? await this.becomeInterState(work, was, is) : new Set<string>();
		return {
			work: work.map((row) => ({ ...row, igst: igst.has(row.id) })),
			sent: sent.map((row) => ({ ...row, igst: false })),
		};
	}

	private async becomeInterState(
		work: readonly { id: string; kind: string }[],
		was: PartyFields,
		is: PartyFields,
	): Promise<Set<string>> {
		const settings = await shippingSettingsOf(this.shippingRules);
		const places = await this.locations.list();
		const billedIn = (order: Order): string | null => {
			const billed = billedAddressOf(order, settings);
			return billed.status === 'found' ? billed.address.stateCode : null;
		};
		const found = new Set<string>();
		for (const { id, kind } of work) {
			const order = kind === 'order' ? await this.orders.findById(id) : null;
			if (!order) continue;
			const from = order.shipsFromLocationId ?? defaultStockLocation(places);
			const ours = places.find((place) => place.id === from)?.stateCode;
			const moved = billedIn(orderForBuyer(order, was, is, ''));
			if (ours && billedIn(order) === ours && moved !== ours) found.add(id);
		}
		return found;
	}

	/**
	 * Gives the ticked work the new details, in the step that saves them. What is open is read in that step: an order that
	 * got its invoice, or a draft that was sent, since the window was opened stays as it was issued.
	 */
	async settle(partyId: string, moved: PartyChange, context: TransactionContext): Promise<Settled> {
		const { was, is, change, by, at } = moved;
		const [take, leave, again] = [new Set(change.take), new Set(change.leave), new Set(change.sendAgain)];
		const { work, sent } = await this.papers.openWork(partyId, context);
		const done = { took: [] as string[], kept: [] as string[], toSendAgain: [] as string[] };
		const before = supplierOnPaper(was, 'beforeChange');
		const stamp = { updatedAt: at, updatedBy: by };
		for (const { id, kind, number } of work) {
			if (kind === 'order') {
				const order = take.has(id) ? await this.orders.findById(id) : null;
				if (order) {
					const next = { ...orderForBuyer(order, was, is, at), updatedAt: at };
					await this.orders.update(next, order.revision ?? 0, context);
					done.took.push(order.orderNumber);
				}
				continue;
			}
			const stays = leave.has(id);
			const taken = <Draft extends Pick<PurchaseOrder, 'supplierOnPaper'>>(draft: Draft): Draft => ({
				...draft,
				...stamp,
				...(stays
					? { supplierOnPaper: draft.supplierOnPaper ?? before }
					: { supplierOnPaper: null, supplierName: is.legalName }),
			});
			if (kind === 'purchaseOrder') await this.change(this.purchaseOrders, id, taken, context);
			else await this.change(this.purchaseReturns, id, taken, context);
			done[stays ? 'kept' : 'took'].push(number ?? id);
		}
		for (const { id, number } of sent.filter((one) => again.has(one.id))) {
			await this.change(
				this.purchaseOrders,
				id,
				(order) => ({ ...order, ...stamp, sendNewDetails: true }),
				context,
			);
			done.toSendAgain.push(number ?? id);
		}
		return Object.fromEntries(Object.entries(done).filter(([, numbers]) => numbers.length));
	}

	/** One paper of the supplier's changed over the copy this step read. */
	private async change<Paper extends { version: number }>(
		store: PaperStore<Paper>,
		id: string,
		to: (paper: Paper) => Paper,
		context: TransactionContext,
	): Promise<void> {
		const paper = await store.findById(id, context);
		if (paper) await store.save(to(paper), paper.version, context);
	}
}
