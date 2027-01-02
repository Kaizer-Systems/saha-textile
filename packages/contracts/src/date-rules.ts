import { z } from 'zod';

import { Id, IsoDateTime } from './common';
import { IsoDate } from './purchasing';

/**
 * Date rules (Part 9; approved 26 Dec 2026): what a date means decides which days it may hold. Core's
 * `date-rules` works the limits out; these are the shapes the calendar reads and Settings › Date rules saves.
 */

/** What a date records. Every date field has exactly one meaning, and its limits follow from it. */
export const DateMeaning = z.enum([
	/** Something that happened: a parcel left, money came in, goods were counted. */
	'event',
	/** A document of the company's own. */
	'ourdoc',
	/** Another party's document, as printed on it. */
	'theirdoc',
	/** Something meant to happen: a sale's start, a delivery expected. */
	'plan',
	/** A month, quarter or year being worked on. */
	'period',
	/** A fact about a person or the business: a birth, a joining, the books start. */
	'identity',
	/** How long something is good. */
	'validity',
	/** A range somebody looks at. */
	'view',
	/** The days a law was in force, in the dated rule data. */
	'ruledata',
]);
export type DateMeaning = z.infer<typeof DateMeaning>;

/** How finely a field keeps its time: a day, a moment, a month, or a financial year by its name (`2026-27`). */
export const DateGrain = z.enum(['day', 'moment', 'month', 'year']);
export type DateGrain = z.infer<typeof DateGrain>;

/** Why a day can't be chosen: one reason for each boundary. */
export const DateWhy = z.enum([
	'not_a_day',
	'after_today',
	'before_books',
	'year_finalised',
	'year_closed',
	'month_locked',
	/** Closed for staff: somebody who may post there still can. */
	'month_closed',
	'gst_filed',
	/** The month's payroll was run, so nothing in it that the pay was worked out from changes. */
	'payroll_run',
	/** Before the thing it follows: shipped before the order. */
	'before_event',
	/** After the thing that must come later. */
	'after_event',
	/** The two ends of one range the wrong way round. */
	'before_start',
	'after_end',
	/** A plan can't start in the past. */
	'before_now',
	'beyond_horizon',
	/** Further ahead than this one kind of day may lie, whatever the company plans: how far is on the limit (`ahead`). */
	'beyond_own_limit',
	/** What is entered a year at a time, once that year is known: further than the end of next year is a slip in typing. */
	'beyond_next_year',
	'under_age',
	/** Further back than the person's rights let them date an entry. */
	'past_role_limit',
	/** Older than the company's own policy for a claim. */
	'past_claim_limit',
	/** Older than books and records are kept: a slip in typing. */
	'before_records',
	/** Before the oldest entry a list or a report shows, when that is older than the books. */
	'nothing_older',
	/** The month or year isn't over yet. */
	'not_ended',
	/** A range longer than may be read at once. */
	'too_long',
	/** What covers a whole GST year ends on that year's last day alone. */
	'not_year_end',
	/** What is closed is closed a whole month at a time, so its day is a month's last. */
	'not_month_end',
]);
export type DateWhy = z.infer<typeof DateWhy>;

/** The things a day follows or must come before. An area adds its own, with its words in the admin. */
export const DateEvent = z.enum([
	'order',
	'shipped',
	'delivered',
	/** The money came in: what a certificate, a refund in PayPal or a dispute is about. */
	'received',
	/** The payment dispute was opened. */
	'dispute',
	/** The voucher a reversal turns round was entered. */
	'voucher',
	/** The bank account, the loan or the deposit was opened in the books. */
	'account_opened',
	/** The cash was counted on its sheet. */
	'cash_sheet',
	/** The first day of the month whose tax a challan pays. */
	'tax_month',
	/** A customer deducted TDS from what they paid us. */
	'deducted',
	/** A customer's money was taken: the payment, or the card sales, that a payout pays. */
	'taken',
	/** The supplier's bill, by the day on it. */
	'bill',
	/** What is paid for was received: a self-invoice's service or goods, the goods of a purchase entry. */
	'supplied',
	/** The day after a voucher's own: the first its planned reversal can have. */
	'after_voucher',
	/** The last day of the month a provider's fee invoice bills. */
	'billed_month',
	/** The day after the last day of what is filed or signed off: a return's month or quarter, a financial year. */
	'period_over',
	/** The return a correction puts right, or the correction before it, was filed. */
	'return_filed',
	/** The month before the one a GST return is for. */
	'before_return',
	/** An asset was put to use. */
	'put_to_use',
	/** An asset was sold. */
	'sold',
	/** The goods went back to the supplier. */
	'sent_back',
	/** An order of the department was made. */
	'assessed',
	/** The appeal against it was filed. */
	'appealed',
	/** The appeal was decided. */
	'decided',
	/** The day before the books start: the last day of a balance they open with. */
	'books_eve',
	/** The day a written agreement was signed. */
	'agreementSigned',
	/** The first and the last day of the month a salary is for. */
	'payMonth',
	'payMonthEnd',
	/** The first day of the year a bonus is for. */
	'bonusYear',
	/** The first and the last day a statutory return covers. */
	'returnStart',
	'returnEnd',
	'joining',
	/**
	 * The day the oldest staff advance still owed was given; for a joining day, the first one given. For a bill, the day
	 * money was first paid ahead to its supplier.
	 */
	'advance',
	/** The tax invoice an e-invoice or an e-way bill is for. */
	'invoice',
	/** The refund was paid: what comes back can't come before it. */
	'refund',
	/** A set-off between a business's two accounts was made. */
	'set_off',
	/** Pieces of a transfer were found missing on arrival: what the carrier owes for. */
	'missing',
	/** The e-way bill was made: it can't have ended before. */
	'ewb_made',
	/** The validity an e-way bill has now runs out: an extension goes past it. */
	'ewb_over',
	/** The birth date and the leaving day of an employee, and the day their first pay change starts. */
	'birth',
	'leaving',
	'payChange',
	/** The first day a new pay change can start: the day after the last one, or after the joining where there is none. */
	'afterPayChange',
	'afterJoining',
	/** The last day of the financial year an income-tax regime was chosen for. */
	'taxYearEnd',
	/** What the books already hold: their first entry, and the day after their opening balances. */
	'firstEntry',
	'afterOpening',
	/** The day the books start as it is set, which only an Administrator moves earlier. */
	'booksStartSet',
	/** The first day a new partnership deed can start: the day after the one in force began. */
	'afterDeed',
	/** The first day new payroll rules can start: the day after the last month whose payroll is approved. */
	'afterApprovedMonth',
	/** The first day of the version of the payroll rules a holiday stands in. */
	'rulesStart',
	/** Money last went into the bank that another one now takes over from. */
	'bank_money',
	/** The bank was last changed. */
	'bank_changed',
	/** The day after the bank was last changed. */
	'after_bank_changed',
	/** The day after the last payment a machine or a QR code took at the place it leaves. */
	'after_payment',
	/** It last moved to another place. */
	'moved',
]);
export type DateEvent = z.infer<typeof DateEvent>;

/** The date fields of an area, one list each. Core gives every one a rule, the API a reader, the admin its words. */
export const ORDER_DATE_FIELDS = [
	'order.orderedOn',
	'order.shipOnOrAfter',
	'order.shippedOn',
	'order.deliveredOn',
] as const;
export const SALE_EVENT_DATE_FIELDS = ['saleEvent.startsAt', 'saleEvent.endsAt'] as const;
/** Money of an order or a customer: when it came in, went back, or was fought over. */
export const MONEY_DATE_FIELDS = [
	'payment.receivedOn',
	'payment.firaDate',
	'businessReceipt.receivedOn',
	'paypalRefund.date',
	'dispute.openedOn',
	'dispute.closedOn',
	'dispute.paidBackOn',
	'dispute.writtenOffOn',
	'courierClaim.receivedOn',
	'setOff.undoneOn',
] as const;
/** The books: a voucher's own day, a supplier's bill, and money paid, moved or owed. */
export const BOOKS_DATE_FIELDS = [
	'voucher.date',
	'voucher.reverseOn',
	'voucherReversal.date',
	'purchase.billDate',
	'purchase.goodsReceivedOn',
	'purchasePayment.paidOn',
	'purchaseOrder.expectedBy',
	'purchaseReturn.settledOn',
	'purchaseReturn.noteDate',
	'selfInvoice.receivedOn',
	'selfInvoice.forMonth',
	'selfInvoicePayment.paidOn',
	'expenseBill.billDate',
	'expenseBill.assetPutToUseOn',
	'expenseBillPayment.paidOn',
	'expenseBillSetOff.date',
	'expenseBillNote.date',
	'feeInvoice.month',
	'feeInvoice.date',
	'supplierAdvance.paidOn',
	'supplierPrepaidUse.date',
	'advanceUse.date',
	'businessSetOff.on',
	'businessReceipt.returnedOn',
	'partyOpening.billDate',
	'partyOpening.date',
	'partyOpening.dueOn',
	'openingStock.receivedOn',
	'partyOpeningPayment.paidOn',
	'bankTransfer.date',
	'bankStatement.lineDate',
	'bankAccount.openingOn',
	'bankAccount.maturesOn',
	'settlement.date',
	'settlement.salesDate',
	'cashSheet.depositDate',
	'petty.billDate',
	'expenseClaim.spentOn',
	'tdsChallan.month',
	'tdsChallan.paidOn',
	'tdsReceivable.in26asOn',
	'tdsFiling.filedOn',
	'gstSetOff.paidOn',
	'gstFiling.filedOn',
	'gstOpening.lastPeriod',
	'gstr2b.month',
	'bookPeriod.month',
	'yearClose.finalisedOn',
	'gstRegistration.from',
	'gstRegistration.lutValidTill',
	'govCorrection.month',
	'govCorrection.year',
	'govCorrection.quarterYear',
	'govCorrection.quarter',
	'govCorrection.orderDate',
	'govCorrection.appealOn',
	'govCorrection.paidOn',
	'govCorrection.decidedOn',
	'asset.putToUseOn',
	'assetDisposal.on',
	'assetSaleNote.on',
	'assetCorrection.on',
	'assetFirstMonth.from',
	'depreciation.month',
	'recurring.startOn',
	'recurring.endOn',
	'yearTurnover.financialYear',
	'booksImport.startOn',
	'booksView.asAt',
	'booksView.month',
	'purchaseDifference.billedOn',
	'feeInvoiceList.month',
	'inventory.booksClosedUpTo',
	'gatewayBank.from',
	'paymentMethod.bankFrom',
	'paymentMethod.movesOn',
	'stockReport.asOn',
	'stockReport.month',
	'ruleData.validFrom',
	'ruleData.from',
	'ruleData.to',
	'ruleData.duePeriod',
] as const;
/** The written agreement a business's set-offs stand on: the day it was signed, and the last day it holds. */
export const AGREEMENT_DATE_FIELDS = ['businessAgreement.signedOn', 'businessAgreement.validUntil'] as const;
/** Payroll's money: what was paid to people and to the PF, ESI and tax offices, and the day a return was filed. */
export const PAYROLL_MONEY_DATE_FIELDS = [
	'payroll.paidOn',
	'payroll.bonusPaidOn',
	'payroll.statutoryPaidOn',
	'payroll.statutoryFiledOn',
	'payroll.advanceGivenOn',
	'payroll.advanceSettledOn',
] as const;
/** Papers from the government's portals or for them, the day e-invoices start, a refund the buyer sent back, and the counter's day. */
export const ORDER_PAPER_DATE_FIELDS = [
	'edocs.eInvoiceEnabledFrom',
	'eInvoice.ackDate',
	'eWayBill.generatedOn',
	'eWayBill.validUntil',
	'eWayBill.partBValidUntil',
	'eWayBill.extendedUntil',
	'eWayBill.transportDocDate',
	'shippingBill.date',
	'refundUndo.cameBackOn',
	'counterSummary.date',
	/** The day written on a leaf of a paper invoice book, entered at the counter. */
	'paperLeaf.day',
] as const;
/** Stock moved between locations: when it is needed, its e-way bill's two times, and the carrier's money for lost pieces. */
export const TRANSFER_DATE_FIELDS = [
	'transfer.neededBy',
	'transfer.ewayBillMadeAt',
	'transfer.ewayBillValidUntil',
	'transfer.claimReceivedOn',
] as const;
/** A gift card set to go at a moment of its buyer's choosing, picked in the shop. */
export const GIFT_CARD_DATE_FIELDS = ['giftCard.sendAt'] as const;
/**
 * Facts about a person on the payroll: the year an income-tax declaration is for too, and the day their opening leave was
 * counted on.
 */
export const EMPLOYEE_DATE_FIELDS = [
	'employee.joinedOn',
	'employee.leftOn',
	'employee.dateOfBirth',
	'employee.taxYear',
	'employee.regimeChosenOn',
	'employee.leaveAsOf',
] as const;
/** The day a pay change starts (one person's, or a cycle's for many), and the day that says who a cycle is for. */
export const PAY_CHANGE_DATE_FIELDS = ['payChange.from', 'payChange.joinedBefore'] as const;
/** Settings › Payroll rules: a version's first day, a State's wage notice and holiday, and the joining day the leave rules are tried on. */
export const PAYROLL_RULES_DATE_FIELDS = [
	'payrollRules.from',
	'payrollRules.wagesFrom',
	'payrollRules.noticeDated',
	'payrollRules.holiday',
	'payrollRules.triedJoiningOn',
] as const;
/**
 * A person's attendance: a past day they ask to have put right, one somebody else changes, leave asked for oneself and
 * for another, and a day marked for a whole location (closed, or worked as an extra day). Their own calendars draw them.
 * And a month of attendance as a whole: a penalty is added to it by hand, its sheet is saved, with the extra days worked.
 */
export const ATTENDANCE_DATE_FIELDS = [
	'attendance.askedDay',
	'attendance.changedDay',
	'attendance.leaveDay',
	'attendance.leaveDayFor',
	'attendance.calendarDay',
	'attendance.month',
	'attendance.extraDay',
] as const;
/** When something of the shop runs: a coupon, a rule of a price zone, a banner, and the days a set is sold on. */
export const SHOP_PLAN_DATE_FIELDS = [
	'coupon.validFrom',
	'coupon.validUntil',
	'zoneRule.validFrom',
	'zoneRule.validUntil',
	'banner.startsAt',
	'banner.endsAt',
	'bundle.sellsFrom',
	'bundle.sellsUntil',
] as const;
/**
 * The pages of the shop: when a layout goes live and when it ends, and when a section or a picture of it shows. A draft
 * may hold any day; they are judged when it goes live.
 */
export const PAGE_DATE_FIELDS = [
	'pageSwitch.from',
	'pageSwitch.until',
	'pageSection.from',
	'pageSection.until',
] as const;
/**
 * What the office plans on its other screens: a blog post's own day, a share link's and an automatic reply's days, and
 * the days of a country's hours for offer SMS. The Inbox's search looks around a day, and the hours can be tried on one. A
 * note is pinned to a day of the charts.
 */
export const OFFICE_DATE_FIELDS = [
	'blogPost.publishedAt',
	'shareLink.expiresAt',
	'vacation.startTime',
	'vacation.endTime',
	'inboxSearch.date',
	'smsHours.from',
	'smsHours.to',
	'smsHours.tryDay',
	'insightSeason.from',
	'insightSeason.to',
	'insightNote.day',
] as const;
/** Gift cards: a promotional card's last day, and the season of one year in which an occasion is first in the shop. */
export const GIFT_CARD_ADMIN_DATE_FIELDS = ['giftCard.expiresOn', 'occasionSeason.from', 'occasionSeason.to'] as const;
/** Sales commission: the sales a rule set's version is for, the days its conditions name, and the sale it is tried on. */
export const COMMISSION_DATE_FIELDS = [
	'commissionRule.from',
	'commissionRule.to',
	'commissionRule.soldOn',
	'commissionRule.triedOn',
] as const;
/**
 * The company itself: the day its books start, the day a partners' deed is in force from, and a director's first day; and
 * the day a name, an address or a number that papers carry changed: ours, a location's, a business's or an employee's.
 */
export const COMPANY_DATE_FIELDS = [
	'company.booksStartOn',
	'company.deedFrom',
	'company.directorSince',
	'company.detailsFrom',
	'location.detailsFrom',
	'business.detailsFrom',
	'employee.detailsFrom',
] as const;
export const DATE_FIELD_IDS = [
	...ORDER_DATE_FIELDS,
	...SALE_EVENT_DATE_FIELDS,
	...MONEY_DATE_FIELDS,
	...BOOKS_DATE_FIELDS,
	...AGREEMENT_DATE_FIELDS,
	...PAYROLL_MONEY_DATE_FIELDS,
	...ORDER_PAPER_DATE_FIELDS,
	...TRANSFER_DATE_FIELDS,
	...GIFT_CARD_DATE_FIELDS,
	...EMPLOYEE_DATE_FIELDS,
	...PAY_CHANGE_DATE_FIELDS,
	...PAYROLL_RULES_DATE_FIELDS,
	...ATTENDANCE_DATE_FIELDS,
	...SHOP_PLAN_DATE_FIELDS,
	...PAGE_DATE_FIELDS,
	...OFFICE_DATE_FIELDS,
	...GIFT_CARD_ADMIN_DATE_FIELDS,
	...COMMISSION_DATE_FIELDS,
	...COMPANY_DATE_FIELDS,
] as const;
export const DateFieldId = z.enum(DATE_FIELD_IDS);
export type DateFieldId = z.infer<typeof DateFieldId>;

/** A day, a moment, a month or a year, as the field's grain writes it. */
const DateValue = z.string().min(1).max(40);

/** How far ahead of today a day may lie, by a rule of its own kind. */
export const DateAhead = z.object({ count: z.number().int().positive(), unit: z.enum(['days', 'months']) });
export type DateAhead = z.infer<typeof DateAhead>;

/** The first or the last day that can be chosen, and the one reason it is. */
export const DateLimit = z.object({
	on: DateValue,
	why: DateWhy,
	/** Which thing's day it is, when the limit is another thing's day. */
	event: DateEvent.optional(),
	/**
	 * A plan's first moment only: a moment from this one on, a little before `on`, was "now" when it was picked and is
	 * still taken. Never offered.
	 */
	stillFrom: DateValue.optional(),
	/** `not_ended` only: a month or year opens on its own last day; left out, on the day after it. */
	onLastDay: z.boolean().optional(),
	/** `beyond_own_limit` only: how far ahead it is, for the calendar's line. */
	ahead: DateAhead.optional(),
});
export type DateLimit = z.infer<typeof DateLimit>;

/** Days in a row that can't be chosen, both ends included. */
export const DateStretch = z.object({ from: DateValue, to: DateValue, why: DateWhy });
export type DateStretch = z.infer<typeof DateStretch>;

/**
 * Days that can be chosen though their month is shut for the books: what happened keeps its own day, and this says
 * what the books do with it.
 */
export const DatePosting = DateStretch.extend({
	/**
	 * `moved`: the entry is dated `postOn`, the first open day. `claimed`: the books keep the day, and the input tax goes
	 * into `claimMonth`'s return. `nowhere`: no month up to today's takes it.
	 */
	how: z.enum(['moved', 'claimed', 'nowhere']),
	postOn: IsoDate.nullable(),
	claimMonth: z.string().nullable(),
});
export type DatePosting = z.infer<typeof DatePosting>;

/** What may be chosen for a field right now, as the server works it out. */
export const DateBounds = z.object({
	meaning: DateMeaning,
	grain: DateGrain,
	/** Null: no first or no last day. */
	first: DateLimit.nullable(),
	last: DateLimit.nullable(),
	shut: z.array(DateStretch),
	posts: z.array(DatePosting),
	/** A day before this one is taken with a reason: a claim older than the claim limit, entered for somebody else. */
	needsReason: z.object({ before: DateValue, days: z.number().int() }).optional(),
});
export type DateBounds = z.infer<typeof DateBounds>;

/** `GET /admin/date-rules/bounds`: asked when a calendar opens. */
export const DateBoundsQuery = z.object({
	field: DateFieldId,
	/** The record the date belongs to; left out for a new one. */
	record: Id.optional(),
	/** One row of it: a parcel of an order. */
	row: Id.optional(),
	/** Where a new record is made: a filed GST return shuts the months of its own registration only. */
	location: Id.optional(),
	/** Who a new record is about, when the limits are theirs: the employee a claim or a pay change is for. */
	about: Id.optional(),
});
export type DateBoundsQuery = z.infer<typeof DateBoundsQuery>;

export const DateBoundsView = DateBounds.extend({
	field: DateFieldId,
	/** The moment the limits were worked out, and that day in India. */
	asOf: IsoDateTime,
	today: IsoDate,
	/** The company's numbers the calendar's line names. */
	horizonMonths: z.number().int(),
	staffBackDays: z.number().int(),
	/** The day (month, year) an empty box opens its calendar on: today, or where the answer most likely lies. */
	opensOn: DateValue,
});
export type DateBoundsView = z.infer<typeof DateBoundsView>;

/** The five levels a day keyed late is judged by; each date field that has one names it. */
export const DateLateKind = z.enum(['delivery', 'money', 'stock', 'supplierBills', 'journals']);
export type DateLateKind = z.infer<typeof DateLateKind>;

/**
 * The true day a write recorded and how many days later it was keyed, both in India: what the write puts into its own
 * audit row, and what the accountant's list of late entries reads.
 */
export const DateStamp = z.object({
	date: IsoDate,
	keyedLate: z.number().int().nonnegative(),
	/** Null: a day the list has no level for. */
	kind: DateLateKind.nullable(),
});
export type DateStamp = z.infer<typeof DateStamp>;

const Days = z.number().int().min(0).max(365);

/** Settings › Date rules: the company's own numbers. The law's values are never kept here. */
export const DateRulesSettings = z.object({
	/** An entry keyed more than these days after the day it records is on the accountant's list. */
	lateAfterDays: z
		.object({
			delivery: Days.default(2),
			money: Days.default(7),
			stock: Days.default(7),
			supplierBills: Days.default(30),
			journals: Days.default(7),
		})
		.prefault({}),
	/** The furthest a plan may be, in months from today. */
	horizonMonths: z.number().int().min(1).max(60).default(12),
	/** How old a spend a person may still claim. */
	claimBackDays: z.number().int().min(1).max(730).default(90),
	/** How far back somebody below the accountant may date an entry. */
	staffBackDays: Days.default(7),
	/** How far back staff may ask for their attendance to be put right, and a manager may put it right. */
	attendanceStaffBackDays: Days.default(7),
	attendanceManagerBackDays: Days.default(30),
	/** The youngest age on the joining day; null: the law's own (dated labour data). Never below the law's. */
	youngestAge: z.number().int().min(1).max(99).nullable().default(null),
	revision: z.number().int().nonnegative().default(0),
	updatedAt: IsoDateTime.nullable().default(null),
	updatedBy: Id.nullable().default(null),
});
export type DateRulesSettings = z.infer<typeof DateRulesSettings>;

export const DateRulesWrite = DateRulesSettings.omit({ updatedAt: true, updatedBy: true })
	.extend({
		/** The settings read before the change: a save over a newer one is refused. */
		revision: z.number().int().nonnegative(),
		/**
		 * How far a full stock count may be worked back or forward to the year's end; null: the law data's. Kept with the
		 * year-end count settings (`InventorySettings.yearEndCount`), which the year's close reads.
		 */
		countRollDays: z.number().int().min(0).max(120).nullable(),
	})
	.strict();
export type DateRulesWrite = z.infer<typeof DateRulesWrite>;

/** The rows fixed by the law or by the books: read, never typed. */
export const DateLawRowKey = z.enum([
	'books_start',
	'gst_filed',
	'year_finalised',
	'months_ended',
	'not_future',
	'credit_deadlines',
	'einvoice_window',
	'working_age',
	'records_kept',
]);
export type DateLawRowKey = z.infer<typeof DateLawRowKey>;

export const DateLawRow = z.object({
	key: DateLawRowKey,
	/** The day it is in force on, when it comes from dated rule data, and the law's own words for where it stands. */
	inForceOn: IsoDate.nullable(),
	source: z.string().nullable(),
	/** The values its sentence names. */
	values: z.record(z.string(), z.union([z.string(), z.number()])),
});
export type DateLawRow = z.infer<typeof DateLawRow>;

export const DateRulesView = z.object({
	settings: DateRulesSettings,
	/** Null: the law data's distance is used. */
	countRollDays: z.number().int().nullable(),
	/** What the law data gives today, used wherever the company set nothing; null when no entry is in force. */
	law: z.object({
		youngestAge: z.number().int().nullable(),
		adultAge: z.number().int().nullable(),
		countRollDays: z.number().int().nullable(),
		/** The days round the year's end on which a full count needs no working back or forward. */
		countWindow: z.object({ from: IsoDate, to: IsoDate }).nullable(),
	}),
	/** The last day of the financial year a count is worked back or forward to. */
	yearEnd: IsoDate,
	rows: z.array(DateLawRow),
	/** Who saved it last, by name. */
	updatedByName: z.string().nullable(),
});
export type DateRulesView = z.infer<typeof DateRulesView>;
