import { Inject, Injectable } from '@nestjs/common';
import type { DetailChange, DetailOpenWork, Order } from '@saha-textile/contracts';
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

	/** The open work as the window lists it; with a new State, which orders' tax becomes IGST. */
	async list(
		partyId: string,
		was: PartyFields,
		stateCode: string | undefined,
	): Promise<{ work: DetailOpenWork[]; sent: DetailOpenWork[] }> {
		const { work, sent } = await this.papers.openWork(partyId);
		const moves = stateCode !== undefined && stateCode !== was.stateCode;
		const igst = moves ? await this.becomeInterState(work, was, { ...was, stateCode }) : new Set<string>();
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
		const [take, leave, again] = [change.take, change.leave, change.sendAgain].map((ids) => new Set(ids));
		const { work, sent } = await this.papers.openWork(partyId, context);
		const done = { took: [] as string[], kept: [] as string[], toSendAgain: [] as string[] };
		const before = supplierOnPaper(was, 'beforeChange');
		const stamp = { updatedAt: at, updatedBy: by };
		for (const { id, kind, number } of work) {
			if (kind === 'order') {
				const order = take?.has(id) ? await this.orders.findById(id) : null;
				if (!order) continue;
				const next = { ...orderForBuyer(order, was, is, at), updatedAt: at };
				await this.orders.update(next, order.revision ?? 0, context);
				done.took.push(order.orderNumber);
				continue;
			}
			const store = kind === 'purchaseOrder' ? this.purchaseOrders : this.purchaseReturns;
			const draft = await store.findById(id, context);
			if (!draft) continue;
			const stays = leave?.has(id) === true;
			const next = stays
				? { ...draft, ...stamp, supplierOnPaper: draft.supplierOnPaper ?? before }
				: { ...draft, ...stamp, supplierOnPaper: null, supplierName: is.legalName };
			await (store as { save: (doc: object, version: number, step: TransactionContext) => Promise<number> }).save(
				next,
				draft.version,
				context,
			);
			done[stays ? 'kept' : 'took'].push(number ?? id);
		}
		for (const { id, number } of sent) {
			const order = again?.has(id) ? await this.purchaseOrders.findById(id, context) : null;
			if (!order) continue;
			await this.purchaseOrders.save({ ...order, ...stamp, sendNewDetails: true }, order.version, context);
			done.toSendAgain.push(number ?? id);
		}
		return Object.fromEntries(Object.entries(done).filter(([, numbers]) => numbers.length));
	}
}
