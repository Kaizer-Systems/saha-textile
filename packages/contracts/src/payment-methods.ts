import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { GatewayBank, GatewayCharge, PaymentGatewayId } from './fx';
import { IsoDate } from './purchasing';

/*
 * Brief 26 revision 9 (owner, 30 Nov 2026): payment methods are rows staff set up, not a list in the code. A method
 * (Card, UPI, or one they add) holds instruments (each card machine, QR code or courier) as deep as needed; a setting
 * left empty comes from the nearest level above that has it.
 */

/**
 * R9-D1: the one thing the code decides, because each kind moves money to the bank its own way and so posts its own
 * way. They are the order payment's own method values; on account, set off and the wallet are made by the app and
 * never set up here.
 */
export const PaymentMethodKind = z.enum(['cash', 'bankTransfer', 'upi', 'card', 'cashOnDelivery', 'gateway']);
export type PaymentMethodKind = z.infer<typeof PaymentMethodKind>;

/** The kinds whose money waits in a clearing account, so a row can't take payments until it has a bank (F6). */
export const KINDS_NEEDING_A_BANK: readonly PaymentMethodKind[] = ['upi', 'card', 'cashOnDelivery', 'gateway'];

/** The rows that arrive set up; null for a row staff add. */
export const PaymentMethodSystemKey = z.enum([
	'cash',
	'upi',
	'card',
	'bankTransfer',
	'cheque',
	'cashOnDelivery',
	'gateways',
]);
export type PaymentMethodSystemKey = z.infer<typeof PaymentMethodSystemKey>;

/** Where payments are marked (F2 "Taken at"). Create order's manual payment follows Record payment. */
export const PaymentScreen = z.enum(['counter', 'recordPayment', 'businessReceipt']);
export type PaymentScreen = z.infer<typeof PaymentScreen>;

export const PaymentTakenAt = z.object({
	counter: z.boolean(),
	recordPayment: z.boolean(),
	businessReceipt: z.boolean(),
});
export type PaymentTakenAt = z.infer<typeof PaymentTakenAt>;

/**
 * R9-D4: a method's name is printed ("Paid by Card"), so it has English and বাংলা; an instrument's name stays inside
 * the admin, in English only (its `bn` is empty).
 */
export const PaymentMethodName = z.object({
	en: z.string().trim().min(1).max(80),
	bn: z.string().trim().max(80).default(''),
});
export type PaymentMethodName = z.infer<typeof PaymentMethodName>;

/** F1 "Used at": stores, online orders, or both. Null on a row: as the level above (on a method: everywhere). */
export const PaymentUsedAt = z.object({
	online: z.boolean(),
	locationIds: z.array(Id).max(200),
});
export type PaymentUsedAt = z.infer<typeof PaymentUsedAt>;

/**
 * Revision 11 (Q-e): where a row was before it moved, up to the day it moved (that day not included). Payments and
 * payouts before the move keep the old place.
 */
export const PaymentPlaceBefore = z.object({ usedAt: PaymentUsedAt.nullable(), until: IsoDate });
export type PaymentPlaceBefore = z.infer<typeof PaymentPlaceBefore>;

/** F2 "Charges we expect", by way of paying; `collection` is a courier's cash-on-delivery fee. */
export const PAYMENT_CHARGE_WAYS = ['debitCard', 'creditCard', 'upi', 'internationalCard', 'collection'] as const;
export type PaymentChargeWay = (typeof PAYMENT_CHARGE_WAYS)[number];
export const PaymentMethodCharges = z.object({
	debitCard: GatewayCharge.optional(),
	creditCard: GatewayCharge.optional(),
	upi: GatewayCharge.optional(),
	internationalCard: GatewayCharge.optional(),
	collection: GatewayCharge.optional(),
});
export type PaymentMethodCharges = z.infer<typeof PaymentMethodCharges>;

const PaysInto = z
	.array(GatewayBank)
	.max(50)
	.refine((list) => list.every((bank, i) => i === 0 || bank.from > (list[i - 1] as GatewayBank).from), {
		message: 'pay_bank_dates_order',
	});

const Code = z.string().trim().max(60).nullable();

/** One row of Settings › Payment methods: a method (no parent) or an instrument inside one. */
export const PaymentMethodNode = z.object({
	id: Id,
	parentId: Id.nullable(),
	kind: PaymentMethodKind,
	systemKey: PaymentMethodSystemKey.nullable().default(null),
	name: PaymentMethodName,
	/** Place among its siblings, from 0. */
	order: z.number().int().nonnegative(),
	on: z.boolean(),
	/** On a method only; an instrument is taken wherever its method is. */
	takenAt: PaymentTakenAt.nullable().default(null),
	usedAt: PaymentUsedAt.nullable().default(null),
	/** A card machine's provider ("Pine Labs"); null: as the level above. */
	provider: Code.default(null),
	merchantId: Code.default(null),
	/** Matches a payout file's rows to this machine (F5). */
	terminalId: Code.default(null),
	/** Helps match the bank line of a UPI payment. */
	upiId: z.string().trim().max(80).nullable().default(null),
	/** Its own bank from a day, oldest first; empty: the bank of the nearest level above that has one. */
	paysInto: PaysInto.default([]),
	/** Its own expected charges; null: as the level above. */
	charges: PaymentMethodCharges.nullable().default(null),
	/** A gateway's row: its settings live on Settings › Online payment gateways (revision 8). */
	gateway: PaymentGatewayId.nullable().default(null),
	/** A payment has used it: its kind is fixed and it can't be deleted, only switched off. */
	used: z.boolean().default(false),
	/**
	 * Revision 10, H9: a provider that keeps its charges (a card machine provider, a courier, a gateway): the supplier
	 * who sends its monthly fee invoice (whose State decides the GST on its charges) and the ledger its charges go to.
	 */
	feeInvoicesFrom: Id.nullable().optional(),
	chargesLedgerId: Id.nullable().optional(),
	/** Revision 11 (Q-d): the stores where it is preselected; one row per method per store. */
	defaultAt: z.array(Id).max(200).optional(),
	/** Revision 11 (Q-e): its earlier places, oldest first, each up to the day it moved. */
	placesBefore: z.array(PaymentPlaceBefore).max(50).optional(),
	version: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
	updatedBy: Id.nullable().default(null),
});
export type PaymentMethodNode = z.infer<typeof PaymentMethodNode>;

/** F2 Add a method, or Add inside a row. The kind of a row inside a method is always its method's. */
export const PaymentMethodWrite = z.object({
	parentId: Id.nullable(),
	kind: PaymentMethodKind,
	name: PaymentMethodName,
	on: z.boolean().default(true),
	takenAt: PaymentTakenAt.nullable().default(null),
	usedAt: PaymentUsedAt.nullable().default(null),
	provider: Code.default(null),
	merchantId: Code.default(null),
	terminalId: Code.default(null),
	upiId: z.string().trim().max(80).nullable().default(null),
	charges: PaymentMethodCharges.nullable().default(null),
	/** On Add only: the bank it pays into from the start (F2 Pays into › Choose its own). */
	firstBank: GatewayBank.nullable().default(null),
	/** Revision 11 (Q-d): preselect it at its stores when a payment is marked there. */
	isDefault: z.boolean().optional(),
});
export type PaymentMethodWrite = z.infer<typeof PaymentMethodWrite>;

/**
 * F2 Save on an existing row, over the version the screen read; a move is a new parent. Revision 11 (Q-e): a row a
 * payment used that changes its place says the day it moves (`movesOn`); payments before it keep the old place.
 */
export const PaymentMethodEdit = PaymentMethodWrite.extend({
	version: z.number().int().nonnegative(),
	movesOn: IsoDate.optional(),
});
export type PaymentMethodEdit = z.infer<typeof PaymentMethodEdit>;

/** F2 Pays into › Choose its own: the bank from a day (revision 8's rule: payments before it keep theirs). */
export const PaymentMethodBankWrite = z.object({
	bankAccountId: Id,
	from: IsoDate,
	version: z.number().int().nonnegative(),
});
export type PaymentMethodBankWrite = z.infer<typeof PaymentMethodBankWrite>;

/** H9: who sends a provider's fee invoices and where its charges go, on any row (a gateway's too), over its version. */
export const PaymentMethodFeesWrite = z.object({
	feeInvoicesFrom: Id.nullable(),
	chargesLedgerId: Id.nullable(),
	version: z.number().int().nonnegative(),
});
export type PaymentMethodFeesWrite = z.infer<typeof PaymentMethodFeesWrite>;

/** F2 Pays into › back to the level above: drops its own banks (refused once a payment used one). */
export const PaymentMethodBankClear = z.object({ version: z.number().int().nonnegative() });
export type PaymentMethodBankClear = z.infer<typeof PaymentMethodBankClear>;

/** The second field where a payment is marked, named by kind (F4): Paid to, Machine, Into, Courier. */
export const PaymentInstrumentLabel = z.enum(['paid_to', 'machine', 'into', 'courier']);
export type PaymentInstrumentLabel = z.infer<typeof PaymentInstrumentLabel>;

/** Why a row is greyed in a list (F6); revision 11 (Q-f): every place it is used at is switched off or closed. */
export const PaymentChoiceOff = z.enum(['no_bank', 'switched_off', 'not_here', 'location_off']);
export type PaymentChoiceOff = z.infer<typeof PaymentChoiceOff>;

/** One instrument in the list: "Pine Labs › Plutus 2 · Behala store". A bank transfer's are the bank accounts. */
export const PaymentInstrumentChoice = z.object({
	id: Id,
	/** The path below its method, for the list. */
	path: z.array(z.string()),
	/** The stores it is used at, by name; empty when it isn't tied to one. */
	places: z.array(z.string()),
	/** A bank account of Accounts › Banks, for "straight into our bank" methods (R9-D6). */
	bankAccount: z.boolean(),
	off: PaymentChoiceOff.nullable(),
	/** Revision 11 (Q-d): the store's default, preselected. */
	isDefault: z.boolean().optional(),
});
export type PaymentInstrumentChoice = z.infer<typeof PaymentInstrumentChoice>;

/** One method in a screen's list, with its instruments; the only usable one is picked by itself. */
export const PaymentMethodChoice = z.object({
	id: Id,
	kind: PaymentMethodKind,
	/** A set-up method's key (a receipt by cheque is told from a transfer by it); null for one staff added. */
	systemKey: PaymentMethodSystemKey.nullable().default(null),
	name: PaymentMethodName,
	/** Null when the kind asks for no instrument (cash) or the method has none. */
	label: PaymentInstrumentLabel.nullable(),
	instruments: z.array(PaymentInstrumentChoice),
	off: PaymentChoiceOff.nullable(),
});
export type PaymentMethodChoice = z.infer<typeof PaymentMethodChoice>;

/**
 * Revision 11 (Q-b): the list follows where the payment is taken, never where the order ships from. `locationId` is
 * that store (the counter's, the person's own, or the one picked in "Where was this payment taken?"); absent: not at a
 * store, so only rows marked Online and rows used everywhere.
 */
export const PaymentChoicesQuery = z.object({
	screen: PaymentScreen,
	locationId: Id.optional(),
});
export type PaymentChoicesQuery = z.infer<typeof PaymentChoicesQuery>;

export const PaymentChoices = z.object({ methods: z.array(PaymentMethodChoice) });
export type PaymentChoices = z.infer<typeof PaymentChoices>;

/** What a recorded payment keeps of its method: the row, the instrument and the name printed at the time. */
export const PaymentMethodPick = z.object({
	methodId: Id.nullable().default(null),
	instrumentId: Id.nullable().default(null),
});
export type PaymentMethodPick = z.infer<typeof PaymentMethodPick>;

/**
 * Revision 11 (Q-b, K3): where a payment was taken, sent with it. A store's id, or null for "Not at a store" (a bank
 * transfer, a payment link, the UPI ID on invoices). Absent: the person's own store when they work at one, else not at
 * a store.
 */
export const PaymentPlaceWrite = Id.nullable().optional();
export type PaymentPlaceWrite = z.infer<typeof PaymentPlaceWrite>;

/** Settings › Payment methods (F1): a row with what it takes from the levels above, worked out by the server. */
export const PaymentMethodRowView = PaymentMethodNode.extend({
	/** How deep it sits: 0 for a method. */
	depth: z.number().int().nonnegative(),
	/** The bank it pays into today, and whether that is its own or a level above's (F1 "from Pine Labs"). */
	bank: z
		.object({ bankAccountId: Id, shortName: z.string(), holderId: Id, holderName: z.string(), own: z.boolean() })
		.nullable(),
	/** F1 "Money waits in": the clearing account of the level holding the bank; null for cash and transfers. */
	waitsIn: z.string().nullable(),
	/** The stores it is used at, by name ("Everywhere" when none on any level). */
	places: z.array(z.string()),
	/** Online orders count among where it is used. */
	online: z.boolean(),
	off: PaymentChoiceOff.nullable(),
	/** Whether rows can be added inside it (UPI, card machine and courier methods). */
	holdsRows: z.boolean(),
	/** Revision 11 (L3): this person may change it (a store manager: only rows at their own stores, never a method). */
	mayEdit: z.boolean().optional(),
	/** Revision 11 (K5): the stores where it is preselected, by name. */
	defaultPlaces: z.array(z.string()).optional(),
});
export type PaymentMethodRowView = z.infer<typeof PaymentMethodRowView>;

/**
 * F1; revision 11 (L3): `scoped` when the person sees only the rows at their own locations, who then can't add a
 * method; `places` are the stores they may name on a row (all for a super admin).
 */
export const PaymentMethodsView = z.object({
	rows: z.array(PaymentMethodRowView),
	scoped: z.boolean().optional(),
	places: z.array(z.object({ id: Id, name: z.string(), store: z.boolean() })).optional(),
});
export type PaymentMethodsView = z.infer<typeof PaymentMethodsView>;

/** F5: a gateway, card machine provider or courier whose payout file is imported, with its machines and its bank today. */
export const PaymentProvidersQuery = z.object({ kind: z.enum(['gateway', 'card', 'cashOnDelivery']) });
export type PaymentProvidersQuery = z.infer<typeof PaymentProvidersQuery>;

export const PaymentProvider = z.object({
	id: Id,
	/** Its path below the method ("Pine Labs", or "Pine Labs › Plutus 2" for a machine with its own bank). */
	path: z.array(z.string()),
	merchantId: z.string().nullable(),
	/** An online gateway's own id; left out for a provider that isn't one. */
	gateway: PaymentGatewayId.nullable().optional(),
	/** The bank its payouts reach today (its own or a level above's); null while none is chosen. */
	bankAccountId: Id.nullable(),
	machines: z.array(z.object({ id: Id, name: z.string(), terminalId: z.string().nullable() })),
});
export type PaymentProvider = z.infer<typeof PaymentProvider>;

export const PaymentProviders = z.object({ providers: z.array(PaymentProvider) });
export type PaymentProviders = z.infer<typeof PaymentProviders>;
