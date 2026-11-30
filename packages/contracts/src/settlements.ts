import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * Settlements (accounts brief Q10, D27): the payout files of the payment gateways and the couriers' cash-on-delivery
 * remittances, each payout matched to the order payments it pays and posted as Bank, charges and the input GST on
 * them against what the gateway or courier held. A gateway payment missing from every payout after 7 days is flagged.
 */

/** Revision 6, C2: a store's card machine pays out the counter's card takings, less the bank's charges and GST. */
export const SettlementKind = z.enum(['gateway', 'cod', 'card_machine']);
export type SettlementKind = z.infer<typeof SettlementKind>;

/** One row of a payout file: the payment (gateway id or order number) and its money, in paise. */
export const SettlementRowWrite = z.object({
	payoutReference: z.string().trim().min(1).max(80),
	date: IsoDate,
	reference: z.string().trim().min(1).max(120),
	grossPaise: z.number().int().nonnegative(),
	chargesPaise: z.number().int().nonnegative().default(0),
	gstPaise: z.number().int().nonnegative().default(0),
	/** A card machine's batch: the day of the card sales it pays (the payout's day before, when the file has none). */
	salesDate: IsoDate.nullable().default(null),
	/**
	 * Brief 26 revision 7, D2: what a payment gateway kept back from this payout to make up its balance below zero (a
	 * dispute it took the money for). It never reached the bank, and was already taken out of the gateway's clearing.
	 */
	keptBackPaise: z.number().int().nonnegative().default(0),
	/** Brief 26 revision 9 (F5): the machine's terminal ID, which matches the row to it in Payment methods. */
	terminalId: z.string().trim().max(60).nullable().optional(),
});
export type SettlementRowWrite = z.infer<typeof SettlementRowWrite>;

export const SettlementImportWrite = z
	.object({
		kind: SettlementKind,
		/** Who paid out: the gateway or the courier, as named on the screen ("CCAvenue", "Shiprocket"). */
		provider: z.string().trim().min(2).max(40),
		bankAccountId: Id,
		fileName: z.string().trim().max(200).default(''),
		rows: z.array(SettlementRowWrite).min(1).max(5000),
		/** A card machine's store: whose counter card sales the payout clears. */
		locationId: Id.nullable().default(null),
		/**
		 * Brief 26 revision 9 (F5): the provider or courier picked from Settings › Payment methods; a card machine's rows
		 * are then matched to its machines by terminal ID, at whatever store they are.
		 */
		methodRowId: Id.nullable().optional(),
	})
	.refine((write) => write.kind !== 'card_machine' || write.locationId !== null || !!write.methodRowId, {
		message: 'settlement_store_needed',
		path: ['locationId'],
	})
	.refine((write) => write.kind === 'gateway' || write.rows.every((row) => row.keptBackPaise === 0), {
		message: 'settlement_kept_back_gateway_only',
		path: ['rows'],
	});
export type SettlementImportWrite = z.infer<typeof SettlementImportWrite>;

export const SettlementRow = SettlementRowWrite.omit({ payoutReference: true, date: true }).extend({
	orderId: Id.nullable(),
	orderNumber: z.string().nullable(),
	paymentId: Id.nullable(),
	/** A card machine's batch: what the store took by card on its sales day (0: none, so it is not matched). */
	cardSalesPaise: z.number().int().nonnegative().nullable().default(null),
	/** Brief 26 revision 8 (R8-D2): the charges and GST its payment was expected to cost (null: nothing expected). */
	expectedChargesPaise: z.number().int().nonnegative().nullable().default(null),
	/** Revision 9 (F5): the machine its terminal ID matched (null: none, or a payout matched by store). */
	instrumentId: Id.nullable().optional(),
});
export type SettlementRow = z.infer<typeof SettlementRow>;

export const Settlement = z.object({
	id: Id,
	kind: SettlementKind,
	provider: z.string(),
	/** The payout's own reference (the bank UTR), which its statement line carries. */
	payoutReference: z.string(),
	date: IsoDate,
	bankAccountId: Id,
	rows: z.array(SettlementRow),
	grossPaise: z.number().int(),
	chargesPaise: z.number().int(),
	gstPaise: z.number().int(),
	/** Revision 7, D2: what the gateway kept back from the payout to make up its balance below zero. */
	keptBackPaise: z.number().int().nonnegative().default(0),
	/** What reached the bank: gross less charges, their GST and anything kept back. */
	netPaise: z.number().int(),
	/**
	 * Revision 8 (R8-D2, E4): what should have reached the bank (null: no payment in it said what it would cost), what
	 * reached it less that, and how many of its payments cost something else.
	 */
	expectedPaise: z.number().int().nullable().default(null),
	differencePaise: z.number().int().default(0),
	differingRows: z.number().int().nonnegative().default(0),
	/** Rows matched to an order payment (a card machine's: to card sales on their day). */
	matched: z.number().int().nonnegative(),
	/** A card machine's store. */
	locationId: Id.nullable().default(null),
	/** Revision 9 (F5): the provider or courier picked from Payment methods. */
	methodRowId: Id.nullable().optional(),
	voucherId: Id.nullable(),
	fileName: z.string(),
	createdAt: IsoDateTime,
	createdBy: Id.nullable(),
});
export type Settlement = z.infer<typeof Settlement>;

/** Q10 before saving: each payout of the file, its rows matched, and whether it was imported already. */
export const SettlementPreview = z.object({
	payouts: z.array(
		Settlement.pick({
			payoutReference: true,
			date: true,
			rows: true,
			grossPaise: true,
			chargesPaise: true,
			gstPaise: true,
			keptBackPaise: true,
			netPaise: true,
			expectedPaise: true,
			differencePaise: true,
			differingRows: true,
			matched: true,
		}).extend({ already: z.boolean() }),
	),
});
export type SettlementPreview = z.infer<typeof SettlementPreview>;

export const SettlementListQuery = z.object({
	kind: SettlementKind.default('gateway'),
	from: IsoDate,
	to: IsoDate,
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(20),
	/** Revision 8 (E4): every payout of the kind, or only those that differ from what was expected. */
	show: z.enum(['all', 'differences']).default('all'),
});
export type SettlementListQuery = z.infer<typeof SettlementListQuery>;

export const SettlementList = z.object({
	items: z.array(Settlement),
	total: z.number().int().nonnegative(),
	counts: z.record(SettlementKind, z.number().int().nonnegative()),
	/** Revision 8 (E4): payouts of the kind in the period that differ from what was expected. */
	differences: z.number().int().nonnegative().default(0),
	/** Gateway payments received more than 7 days ago that no payout has paid yet. */
	unsettled: z.array(
		z.object({
			paymentId: Id,
			orderId: Id,
			gateway: z.string(),
			reference: z.string().nullable(),
			receivedOn: IsoDate,
			amountINR: z.number(),
		}),
	),
});
export type SettlementList = z.infer<typeof SettlementList>;
