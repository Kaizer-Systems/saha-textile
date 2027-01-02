import { z } from 'zod';

import { PhoneNumber, PhoneNumberInput, SavedAddressRow, SavedAddressWrite } from './address-book';
import { EnteredINR, FormKey, Id, IsoDateTime, ListIds, PriceINR } from './common';
import { DetailChange } from './dated-details';
import { Gstin, Pan } from './gst';
import { PaymentPlaceWrite } from './payment-methods';
import {
	IsoDate,
	PartyDetails,
	PurchaseTaxType,
	Supplier,
	SupplierKind,
	supplierPlaceIssues,
	SupplierWrite,
	TdsOnPayment,
} from './purchasing';

/**
 * Businesses: customers and suppliers as companies in one record (owner, 2026-11-20; brief bz01–bz06,
 * so01–so04). The supplier record of the purchases module IS the business record: a business that
 * sells to us has the supplier role (the supplier fields, unchanged), one that buys from us has the
 * customer role (zone, credit limit, credit days, standing), and one can have both.
 *
 * Each side keeps its own account (concern K5): what they owe us (receivable) and what we owe them
 * (payable) are never netted automatically. Other businesses may allow a set-off between the two
 * accounts, only under a written agreement (a standing one or a one-off); Saha Textile keeps it off.
 */

export const BusinessType = z.enum([
	'proprietorship',
	'partnership',
	'llp',
	'privateLimited',
	'publicLimited',
	'huf',
	'trustOrSociety',
	'government',
	'other',
]);
export type BusinessType = z.infer<typeof BusinessType>;

/** Active · credit on hold (orders only when paid) · blocked (no new orders). */
export const BusinessStanding = z.enum(['active', 'creditOnHold', 'blocked']);
export type BusinessStanding = z.infer<typeof BusinessStanding>;

export const BusinessContact = z.object({
	id: Id,
	name: z.string().trim().min(1).max(120),
	role: z.string().trim().max(80).default(''),
	email: z.string().trim().email().nullable().default(null),
	mobile: PhoneNumber.nullable().default(null),
	/** The accounts contact gets payment links and statements. One per business. */
	isAccounts: z.boolean().default(false),
});
export type BusinessContact = z.infer<typeof BusinessContact>;

export const BusinessContactWrite = BusinessContact.omit({ id: true, mobile: true }).extend({
	id: Id.optional(),
	mobile: PhoneNumberInput.nullable().default(null),
});
export type BusinessContactWrite = z.infer<typeof BusinessContactWrite>;

/** The customer side: zone, credit and standing. */
export const BusinessCustomerRole = z.object({
	zoneId: Id,
	creditLimitINR: PriceINR.default(0),
	creditDays: z.number().int().min(0).max(365).default(0),
	standing: BusinessStanding.default('active'),
	standingReason: z.string().max(500).nullable().default(null),
	standingBy: z.string().nullable().default(null),
	standingAt: IsoDateTime.nullable().default(null),
});
export type BusinessCustomerRole = z.infer<typeof BusinessCustomerRole>;

/** Set-off between the two accounts: never, or under a standing written agreement. */
export const SetOffSetting = z.discriminatedUnion('mode', [
	z.object({ mode: z.literal('never') }),
	z.object({
		mode: z.literal('agreement'),
		reference: z.string().trim().min(1).max(80),
		signedOn: IsoDate,
		validUntil: IsoDate.nullable().default(null),
		/** The signed copy, from Media. */
		mediaId: Id,
	}),
]);
export type SetOffSetting = z.infer<typeof SetOffSetting>;

/** The papers of ours to pay that a set-off can settle. */
export const SetOffBillKind = z.enum(['purchaseEntry', 'expenseBill', 'selfInvoice', 'openingBill']);
export type SetOffBillKind = z.infer<typeof SetOffBillKind>;

/** What a business that sells to us carries for the purchases module (the supplier form's own fields). */
export const BusinessSupplierSide = z.object({
	paymentTermsDays: Supplier.shape.paymentTermsDays,
	usesItemCodes: Supplier.shape.usesItemCodes,
	/**
	 * A preview only: a copy of (kind, the supplier's State, the shop's home State), written again at every save of
	 * the party. A bill never reads it where its receiving location has a GST registration: the purchase entry works
	 * the tax type out again from that registration's State.
	 */
	taxType: PurchaseTaxType,
});
export type BusinessSupplierSide = z.infer<typeof BusinessSupplierSide>;

export const Business = z.object({
	id: Id,
	legalName: z.string(),
	tradeName: z.string().default(''),
	businessType: BusinessType.default('other'),
	/**
	 * The party's GST kind (regular, composition, unregistered), the same field the supplier form keeps. Null only on
	 * a record saved before the business form stored it; no kind is assumed for it.
	 */
	kind: SupplierKind.nullable().default(null),
	gstin: z.string().nullable(),
	pan: z.string().nullable(),
	stateCode: z.string(),
	stateName: z.string(),
	/** The registered address the supplier form keeps (line, city, PIN). */
	registeredAddress: Supplier.shape.address,
	/** Brief 26 revision 10, H1: a supplier outside India (the same field as the supplier form's). */
	abroad: Supplier.shape.abroad,
	/** Billing and delivery addresses for its orders, with the same rules as a customer's. */
	addresses: z.array(SavedAddressRow).default([]),
	contacts: z.array(BusinessContact).default([]),
	roles: z.object({
		/** Sells to us: the supplier fields stay on the record as the purchases module reads them. */
		supplier: z.boolean(),
		/** Buys from us. */
		customer: BusinessCustomerRole.nullable(),
	}),
	/**
	 * The supplier side's own fields, as the purchases module reads them from the same record: null while the business
	 * does not sell to us, or while a record saved without them still waits to be completed (`roles.supplier` then
	 * says which). Purchases, expense bills and payments refuse a supplier whose side is not complete.
	 */
	supplier: BusinessSupplierSide.nullable().default(null),
	setOff: SetOffSetting.default({ mode: 'never' }),
	active: z.boolean(),
	notes: z.string().nullable(),
	/** Every earlier name, GSTIN and address with the day it held from; absent before the first change. */
	details: z.array(PartyDetails).optional(),
	revision: z.number().int().nonnegative().default(0),
	createdAt: IsoDateTime,
	updatedAt: IsoDateTime,
});
export type Business = z.infer<typeof Business>;

export const BusinessStandingWrite = z.object({
	standing: BusinessStanding,
	reason: z.string().trim().min(3).max(500),
});
export type BusinessStandingWrite = z.infer<typeof BusinessStandingWrite>;

const REFERENCE_NEEDED = { message: 'setoff_reference_required' };
const SIGNED_ON_NEEDED = { message: 'setoff_signed_on_required' };
const COPY_NEEDED = { message: 'setoff_copy_required' };
const SetOffNever = z.object({ mode: z.literal('never') });
/** What a save sends: an agreement comes whole, and is refused by name for each part that is missing. */
const SetOffAgreement = z.object({
	mode: z.literal('agreement'),
	reference: z.string(REFERENCE_NEEDED).trim().min(1, REFERENCE_NEEDED).max(80),
	signedOn: z.string(SIGNED_ON_NEEDED).min(1, SIGNED_ON_NEEDED).pipe(IsoDate),
	validUntil: IsoDate.nullable().default(null),
	mediaId: z.string(COPY_NEEDED).min(1, COPY_NEEDED).pipe(Id),
});
/** The business's `revision` as it was read; the setting goes over that one, and an older one is refused. */
const OverRevision = { revision: z.number().int().nonnegative() };
/** The setting saved by itself. */
export const SetOffSettingWrite = z.discriminatedUnion('mode', [
	SetOffNever.extend(OverRevision),
	SetOffAgreement.extend(OverRevision),
]);
export type SetOffSettingWrite = z.infer<typeof SetOffSettingWrite>;

/**
 * The business form (bz02): the supplier fields plus the customer side and contacts. What the form changes beside them goes
 * in the same save, each part only when it was changed and for who may change it by itself.
 */
export const BusinessWrite = z
	.object({
		legalName: SupplierWrite.shape.legalName,
		tradeName: z.string().trim().max(80).default(''),
		businessType: BusinessType,
		kind: SupplierWrite.shape.kind,
		gstin: Gstin.nullable().default(null),
		pan: Pan.nullable().default(null),
		stateCode: SupplierWrite.shape.stateCode,
		registeredAddress: SupplierWrite.shape.address,
		/** H1: kept as the supplier form set it; the business form has no field of its own for it. */
		abroad: SupplierWrite.shape.abroad,
		contacts: z.array(BusinessContactWrite).max(20).default([]),
		sellsToUs: z.boolean(),
		/** Present when the business buys from us. */
		customer: z
			.object({
				zoneId: Id,
				creditLimitINR: EnteredINR.max(100_000_000),
				creditDays: z.number().int().min(0).max(365),
			})
			.nullable(),
		/** Supplier fields (only read when `sellsToUs`). */
		supplier: z
			.object({
				paymentTermsDays: z.number().int().min(0).max(365),
				usesItemCodes: z.boolean().default(false),
			})
			.nullable()
			.default(null),
		notes: z.string().trim().max(1000).nullable().default(null),
		active: z.boolean().default(true),
		revision: z.number().int().nonnegative().optional(),
		/** What kind of change a new name, GSTIN or address is; asked when papers carry the old one. */
		change: DetailChange.nullable().optional(),
		/** A new standing and its reason. */
		standing: BusinessStandingWrite.optional(),
		/** A new set-off setting. */
		setOff: z.discriminatedUnion('mode', [SetOffNever, SetOffAgreement]).optional(),
	})
	.superRefine((value, ctx) => {
		if (value.kind !== 'unregistered' && !value.gstin) {
			ctx.addIssue({ code: 'custom', path: ['gstin'], message: 'gstin_required' });
		}
		if (value.gstin && value.gstin.slice(0, 2) !== value.stateCode) {
			ctx.addIssue({ code: 'custom', path: ['stateCode'], message: 'state_differs_from_gstin' });
		}
		for (const issue of supplierPlaceIssues({ ...value, address: value.registeredAddress })) {
			ctx.addIssue({
				code: 'custom',
				...issue,
				path: issue.path[0] === 'address' ? ['registeredAddress', 'pin'] : issue.path,
			});
		}
		if (!value.sellsToUs && !value.customer) {
			ctx.addIssue({ code: 'custom', path: ['customer'], message: 'needs_a_role' });
		}
		if (value.sellsToUs && !value.supplier) {
			ctx.addIssue({ code: 'custom', path: ['supplier'], message: 'supplier_fields_required' });
		}
		if (value.contacts.filter((contact) => contact.isAccounts).length > 1) {
			ctx.addIssue({ code: 'custom', path: ['contacts'], message: 'one_accounts_contact' });
		}
	});
export type BusinessWrite = z.infer<typeof BusinessWrite>;

/** A new business, with the delivery addresses typed on its form. */
export const BusinessCreate = BusinessWrite.safeExtend({
	/**
	 * Saved with the business or not at all. Each is checked as one added later is, and a refusal names its place in this
	 * list (`addresses.1.postalCode`). Of several marked as the default the last one is it; with none marked, the first.
	 */
	addresses: z.array(SavedAddressWrite).optional(),
});
export type BusinessCreate = z.infer<typeof BusinessCreate>;

/** `revision`: the business as it was on the form the window was opened from. Saved by somebody since, it is refused. */
export const BusinessAddressWrite = SavedAddressWrite.extend({
	revision: z.number().int().nonnegative().optional(),
});
export type BusinessAddressWrite = z.infer<typeof BusinessAddressWrite>;

/** The same of a removal, which sends no contents. */
export const BusinessAddressRemoval = z.object({ revision: z.coerce.number().int().nonnegative().optional() });
export type BusinessAddressRemoval = z.infer<typeof BusinessAddressRemoval>;

export const BusinessZoneWrite = z.object({ zoneId: Id });
export type BusinessZoneWrite = z.infer<typeof BusinessZoneWrite>;

/* ---------------------------------------------------------------------------------------------- */
/* The two accounts                                                                                */
/* ---------------------------------------------------------------------------------------------- */

export const LedgerSide = z.enum(['receivable', 'payable']);
export type LedgerSide = z.infer<typeof LedgerSide>;

export const LedgerEntryKind = z.enum([
	'orderOnAccount',
	'invoice',
	'receipt',
	'creditNote',
	'debitNote',
	'purchaseEntry',
	'purchasePayment',
	'purchaseReturn',
	'openingBalance',
	'setOff',
	'reversal',
	/** Money paid back against a credit note (accounts brief B5, Refund now). */
	'refund',
	/**
	 * F-15 (audit, 12 Dec 2026): the TDS the customer deducted from a receipt, as its own row beside it (same receipt
	 * document and number; the note holds the section). With it the account clears as the voucher clears Debtors.
	 */
	'tdsDeducted',
	/**
	 * A-31: a receipt taken back. `receiptBounced`: the cheque was returned (the money part only: TDS the customer
	 * deducted stays). `receiptReversed`: the receipt never happened (its TDS row is turned round by its own
	 * `reversal` row). `bounceCharge`: the bank's charge passed on to the customer. Each is a positive amount owed to
	 * us again, on the receipt's own document.
	 */
	'receiptBounced',
	'receiptReversed',
	'bounceCharge',
	/**
	 * OS-09 (audit verdict, 23 Dec 2026; lead's decision): an order on account is charged from its tax invoices
	 * (`invoice` rows, due from the invoice's day). The order's own row (`orderOnAccount`) is only a hold against the
	 * credit limit; this row lets go of that hold as invoices are made, pieces are left out or the order is cancelled.
	 * Always a negative amount on the order's own document.
	 */
	'orderHoldRelease',
	/**
	 * Money lying on the customer's account put on their orders and opening bills (`used` says which). It moves
	 * nothing on the account, so its amount is always nought.
	 */
	'accountMoneyUsed',
]);
export type LedgerEntryKind = z.infer<typeof LedgerEntryKind>;

/** A set-off's or account money's part of one opening bill of a customer. */
const OpeningShare = z.object({ id: Id, number: z.string(), amountINR: z.number().positive() });

/**
 * One entry in a business's account. On the receivable side a positive amount is owed to us; on the
 * payable side a positive amount is owed by us. Entries are never edited or deleted: a mistake is
 * undone by a reversing entry with its own reason.
 */
export const LedgerEntry = z.object({
	id: Id,
	businessId: Id,
	side: LedgerSide,
	kind: LedgerEntryKind,
	amountINR: z.number().finite(),
	/** The order, receipt, purchase entry or journal this entry comes from. */
	documentType: z.string(),
	documentId: Id,
	documentNumber: z.string().nullable().default(null),
	/** A receipt: how the money came (the limit on cash from one person counts those in cash). */
	method: z.enum(['upi', 'bankTransfer', 'cash', 'cheque', 'card']).optional(),
	/** A receipt's own reference, as it was typed; on one saved before this was kept, only the note holds it. */
	reference: z.string().optional(),
	/**
	 * A receipt marked against Settings › Payment methods: that row and the one picked inside it, which say the bank or
	 * clearing its money landed in. Copied values, kept as recorded on purpose. Absent when it was marked against none.
	 */
	landsBy: z.object({ methodId: Id, instrumentId: Id.nullable() }).optional(),
	/**
	 * A returned cheque's charge: the ledger picked for it, the bank's return day and the day its entry takes, for books
	 * that take it later. Copied values, kept as recorded on purpose: the ledger is the one picked that day, whatever is
	 * done to it since, and the days are the bounce's own. Absent on a charge recorded before they were kept.
	 */
	charge: z.object({ ledgerId: Id, returnedOn: IsoDate, postOn: IsoDate }).optional(),
	/** When it falls due (orders on account: the order date plus credit days). */
	dueOn: IsoDate.nullable().default(null),
	note: z.string().max(500).nullable().default(null),
	reversalOf: Id.nullable().default(null),
	/** A one-off set-off's own signed agreement (a standing one lives on the business). */
	agreement: z.object({ reference: z.string(), signedOn: IsoDate, mediaId: Id }).nullable().default(null),
	/**
	 * A set-off entered in the books: its own record, kept as issued on purpose (its undo is the row that reverses this
	 * one). The bills it settled with each one's part (TDS included), the orders with the payment each keeps, the TDS
	 * deducted by us and by them, and its entry in the books. Absent on a set-off recorded before set-offs were entered there: that one
	 * settled no bill or order, and has a row on the supplier account too.
	 */
	setOff: z
		.object({
			voucherId: Id,
			on: IsoDate,
			tdsINR: z.number().nonnegative().default(0),
			/** TDS the customer deducted from what it owes us: it settled their orders beside the set-off. */
			tdsDeducted: z
				.object({ amountINR: z.number().positive(), section: z.string(), key: z.string().optional() })
				.nullable()
				.default(null),
			bills: z.array(
				z.object({ kind: SetOffBillKind, id: Id, number: z.string(), amountINR: z.number().positive() }),
			),
			orders: z.array(
				z.object({ orderId: Id, orderNumber: z.string(), paymentId: Id, amountINR: z.number().positive() }),
			),
			/** The customer's opening bills it settled. */
			openings: z.array(OpeningShare).default([]),
		})
		.optional(),
	/** Account money put on orders and opening bills: its own record, kept as issued on purpose. */
	used: z
		.object({
			on: IsoDate,
			orders: z.array(
				z.object({ orderId: Id, orderNumber: z.string(), paymentId: Id, amountINR: z.number().positive() }),
			),
			openings: z.array(OpeningShare),
		})
		.optional(),
	at: IsoDateTime,
	by: z.string(),
});
export type LedgerEntry = z.infer<typeof LedgerEntry>;

export const LedgerQuery = z.object({
	side: LedgerSide,
	from: IsoDate.optional(),
	to: IsoDate.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type LedgerQuery = z.infer<typeof LedgerQuery>;

export const LedgerStatementRow = LedgerEntry.extend({ balanceINR: z.number().finite() });
export type LedgerStatementRow = z.infer<typeof LedgerStatementRow>;

export const LedgerStatement = z.object({
	side: LedgerSide,
	openingINR: z.number().finite(),
	rows: z.array(LedgerStatementRow),
	closingINR: z.number().finite(),
	total: z.number().int().nonnegative(),
});
export type LedgerStatement = z.infer<typeof LedgerStatement>;

/** TDS a customer deducted from what it owes us, as its certificate will name it: the tax is ours to claim. */
const TdsDeductedByCustomer = z.object({
	amountINR: EnteredINR.positive().max(100_000_000),
	section: z.string().trim().min(2).max(20),
	/** The entry of the TDS sections rule set the section was picked as: it tells two rows of section 393 apart. */
	key: z.string().trim().min(1).max(60).optional(),
});

/** A receipt on account (bz06): it settles the oldest open orders first unless split by hand. */
export const BusinessReceiptWrite = z.object({
	/** Revision 9 adds a card machine's payment (F4). */
	method: z.enum(['upi', 'bankTransfer', 'cash', 'cheque', 'card']),
	amountINR: EnteredINR.positive().max(100_000_000),
	reference: z.string().trim().min(1).max(80),
	receivedOn: IsoDate,
	/**
	 * A-21, A-22: the first open day the person accepted ("Book it on <day>?") when the day the money was received
	 * lies in a month shut for receipts. The receipt keeps its own day; only its entry in the books takes this one.
	 * Left out, a receipt in a shut month is refused with the day to offer.
	 */
	bookOn: IsoDate.nullable().optional(),
	note: z.string().trim().max(500).nullable().default(null),
	/** Revision 9 (F4): the row of Settings › Payment methods and the instrument picked. */
	methodId: Id.nullable().optional(),
	instrumentId: Id.nullable().optional(),
	/** Revision 11 (K3): where it was taken; the list it was picked from followed it. */
	placeLocationId: PaymentPlaceWrite,
	/**
	 * Revision 10, H7: TDS the customer deducted: the orders are settled by the amount and this, the bank got the
	 * amount, and this is TDS receivable.
	 */
	tdsDeducted: TdsDeductedByCustomer.nullable().optional(),
	/** Empty: oldest first. Otherwise the amount set against each order. */
	allocations: z
		.array(z.object({ orderId: Id, amountINR: EnteredINR.positive() }))
		.max(200)
		.default([]),
});
export type BusinessReceiptWrite = z.infer<typeof BusinessReceiptWrite>;

/** An order the business has on account and not settled, for the receipt's "Settles" table (bz06). */
export const BusinessOpenOrder = z.object({
	orderId: Id,
	orderNumber: z.string(),
	placedAt: IsoDateTime,
	dueOn: IsoDate.nullable(),
	dueINR: PriceINR,
	/** Not an order: a bill still unpaid when the books started, under its own id and number. */
	opening: z.literal(true).optional(),
});
export type BusinessOpenOrder = z.infer<typeof BusinessOpenOrder>;

/** The most papers one set-off names on a side: they are all written in one transaction. */
export const SET_OFF_PAPERS_MAX = 50;

/**
 * A set-off entry (so02, so03): what the business owes us on its tax invoices against what we owe it on its bills, at
 * most the smaller of the two. One journal in the books, one more payment on every bill and order it settles.
 */
export const SetOffWrite = z.object({
	/** Made by the form when it opens and sent with every press, so one set-off is recorded once. */
	requestKey: FormKey,
	amountINR: EnteredINR.positive(),
	/** Under the standing agreement, or a one-off with its own signed copy. */
	basis: z.discriminatedUnion('kind', [
		z.object({ kind: z.literal('standingAgreement') }),
		z.object({
			kind: z.literal('oneOff'),
			reference: z.string().trim().min(1).max(80),
			signedOn: IsoDate,
			mediaId: Id,
		}),
	]),
	note: z.string().trim().min(3).max(500),
	/** The day of the entry (so02); today when left out. */
	on: IsoDate.nullable().default(null),
	/** The bills it settles, each with its part; they add up to the amount and the TDS. Left empty: the oldest first. */
	bills: z
		.array(z.object({ kind: SetOffBillKind, id: Id, amountINR: EnteredINR.positive() }))
		.max(SET_OFF_PAPERS_MAX)
		.default([]),
	/**
	 * The orders whose tax invoices it settles, adding up to the amount and the TDS they deducted. Left empty: the
	 * oldest first.
	 */
	orders: z
		.array(z.object({ orderId: Id, amountINR: EnteredINR.positive() }))
		.max(SET_OFF_PAPERS_MAX)
		.default([]),
	/** TDS deducted from what we owe with this set-off, as with any payment: it settles the bills beside the amount. */
	tds: TdsOnPayment.nullable().default(null),
	/** TDS the customer deducted from what it owes us, as with a receipt: it settles their orders beside the amount. */
	tdsDeducted: TdsDeductedByCustomer.nullable().default(null),
});
export type SetOffWrite = z.infer<typeof SetOffWrite>;

export const SetOffReverseWrite = z.object({
	reason: z.string().trim().min(3).max(500),
	/** The day the undo is dated in the books; today when left out. */
	on: IsoDate.nullable().default(null),
});
export type SetOffReverseWrite = z.infer<typeof SetOffReverseWrite>;

/** Why a bill or an order of the business is not offered for a set-off. */
export const SetOffLeftOut = z.enum(['currency', 'after_day']);
export type SetOffLeftOut = z.infer<typeof SetOffLeftOut>;

/** The day a set-off would be dated; today when left out. */
export const SetOffChoicesQuery = z.object({ on: IsoDate.optional() });
export type SetOffChoicesQuery = z.infer<typeof SetOffChoicesQuery>;

/** What a set-off on one day could settle, both sides, oldest first (the pop-up's own reading). */
export const SetOffChoices = z.object({
	on: IsoDate,
	bills: z.array(
		z.object({
			kind: SetOffBillKind,
			id: Id,
			number: z.string(),
			/** The supplier's own number of it. */
			billNumber: z.string(),
			date: IsoDate,
			dueOn: IsoDate,
			leftINR: z.number().positive(),
			/** The part of `leftINR` before GST that had no TDS worked on it yet: what TDS is worked on. */
			leftBeforeGstINR: z.number().nonnegative(),
		}),
	),
	orders: z.array(
		z.object({
			orderId: Id,
			orderNumber: z.string(),
			invoiceNumbers: z.array(z.string()),
			/** Its oldest unpaid tax invoice's day, and the day that falls due. */
			date: IsoDate,
			dueOn: IsoDate.nullable(),
			leftINR: z.number().positive(),
			/** Not an order: a bill still unpaid when the books started, under its own id and number. */
			opening: z.literal(true).optional(),
		}),
	),
	/** Papers still unpaid that can't be set off, and why. */
	leftOut: z.array(z.object({ id: Id, number: z.string(), why: SetOffLeftOut })),
	/** What the business's tax invoices still owe us, what we owe it on bills, and the advance it holds of ours. */
	owesUsINR: z.number().nonnegative(),
	weOweINR: z.number().nonnegative(),
	advanceINR: z.number().nonnegative(),
	/** The most a set-off can come to: the smaller side. */
	mostINR: z.number().nonnegative(),
});
export type SetOffChoices = z.infer<typeof SetOffChoices>;

/* ---------------------------------------------------------------------------------------------- */
/* Lists                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

export const BusinessListQuery = z.object({
	q: z.string().trim().max(100).optional(),
	role: z.enum(['all', 'customer', 'supplier', 'both']).default('all'),
	standing: BusinessStanding.optional(),
	zoneId: Id.optional(),
	page: z.coerce.number().int().min(1).default(1),
	pageSize: z.coerce.number().int().min(1).max(100).default(15),
});
export type BusinessListQuery = z.infer<typeof BusinessListQuery>;

export const BusinessListRow = z.object({
	id: Id,
	legalName: z.string(),
	tradeName: z.string(),
	gstin: z.string().nullable(),
	stateName: z.string(),
	sellsToUs: z.boolean(),
	/** Sells to us, but its GST kind or payment terms were never saved: no bill can be entered until they are. */
	supplierIncomplete: z.boolean(),
	buysFromUs: z.boolean(),
	zone: z.object({ id: Id, code: z.string(), name: z.string() }).nullable(),
	creditLimitINR: PriceINR.nullable(),
	creditUsedINR: PriceINR.nullable(),
	/** What they owe us (receivable balance). */
	owesUsINR: z.number().finite(),
	/** What we owe them (payable balance). */
	weOweINR: z.number().finite(),
	standing: BusinessStanding.nullable(),
	active: z.boolean(),
});
export type BusinessListRow = z.infer<typeof BusinessListRow>;

export const BusinessListResponse = z.object({
	items: z.array(BusinessListRow),
	total: z.number().int().nonnegative(),
	counts: z.object({
		all: z.number().int(),
		customer: z.number().int(),
		supplier: z.number().int(),
		both: z.number().int(),
		creditOnHold: z.number().int().default(0),
		blocked: z.number().int().default(0),
	}),
});
export type BusinessListResponse = z.infer<typeof BusinessListResponse>;

/** Buyers a form has saved, by `ids=a,b,c`: only what each is called comes back (`BuyerName`). */
export const BuyerNamesQuery = z.object({ ids: ListIds });
export type BuyerNamesQuery = z.infer<typeof BuyerNamesQuery>;

/** What a saved buyer is called now; one the search would not offer (deleted, switched off) has no row. */
export const BuyerName = z.object({ id: Id, name: z.string() });
export type BuyerName = z.infer<typeof BuyerName>;

/** The business picker on Create order: found by name, phone or GSTIN (owner, 2026-11-20), or named by `ids`. */
export const BuyerSearchQuery = z.union([
	BuyerNamesQuery,
	z.object({
		q: z.string().trim().min(1).max(100),
		limit: z.coerce.number().int().min(1).max(25).default(10),
	}),
]);
export type BuyerSearchQuery = z.infer<typeof BuyerSearchQuery>;

export const BusinessBuyerOption = z.object({
	id: Id,
	legalName: z.string(),
	tradeName: z.string(),
	gstin: z.string().nullable(),
	phone: z.string().nullable(),
	zone: z.object({ id: Id, code: z.string(), name: z.string() }),
	standing: BusinessStanding,
	creditLimitINR: PriceINR,
	/** Limit less what they owe us on account. */
	creditAvailableINR: z.number().finite(),
	creditDays: z.number().int().nonnegative(),
	standingReason: z.string().nullable(),
	standingBy: z.string().nullable(),
	/** When the standing was last changed: "Credit on hold since 12 Nov" (ck08). */
	standingAt: IsoDateTime.nullable().default(null),
});
export type BusinessBuyerOption = z.infer<typeof BusinessBuyerOption>;

export const CustomerBuyerOption = z.object({
	id: Id,
	name: z.string(),
	email: z.string().nullable(),
	phone: z.string().nullable(),
	addressCount: z.number().int().nonnegative(),
});
export type CustomerBuyerOption = z.infer<typeof CustomerBuyerOption>;
