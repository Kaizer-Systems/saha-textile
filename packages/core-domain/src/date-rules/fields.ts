import type {
	BookPart,
	DateEvent,
	DateFieldId,
	DateGrain,
	DateLateKind,
	DateMeaning,
	DateWhy,
} from '@saha-textile/contracts';

import type { OwnLimit } from './own-limits';

/**
 * Where a field's first day comes from, apart from the record itself. `books`: the day the books start. `books_eve`:
 * the day before it, where the opening balances stand (or the oldest record, when that is older). `now`: a plan starts
 * from now. `records`: as far back as books and records are kept (law data).
 */
export type DateFloor = 'books' | 'books_eve' | 'now' | 'records';
/**
 * `now`: nothing after today in India. `horizon`: the company's furthest plan. `next_year`: the end of the next calendar
 * year, for a list entered a year at a time. `over`: a month or year that is over, from the day after its last one: a
 * lock, a year's close, a return. Its last day is still running, and shutting the month at noon would leave that
 * afternoon's sales with no open month. `last_day`: from its own last day, for an entry or a run
 * that is dated that day (a month's depreciation, its payroll).
 */
export type DateCeiling = 'now' | 'horizon' | 'next_year' | 'over' | 'last_day';

export interface DateMeaningRule {
	floor: DateFloor | null;
	ceiling: DateCeiling | null;
	/**
	 * Whether somebody below the accountant may date it back only so many days (QF), and by which of the company's numbers
	 * where it isn't the one for all. Only on a field that somebody who posts by hand (`accounts.post`) can also enter: for
	 * any other, nobody could enter the older day instead.
	 */
	roleLimit: boolean | 'attendanceStaffBackDays' | 'attendanceManagerBackDays';
	/**
	 * What a shut month does to it. `refuses`: the day can't be chosen (the company's own vouchers, whose date is their
	 * posting day). `closed_year`: only a closed or finalised year refuses it, for a day that posts nothing itself, so no
	 * lock and no filed return is touched by it. `posts`: it can, since it is true, and the books take it on the first
	 * open day. Null: nothing.
	 */
	shut: 'refuses' | 'closed_year' | 'posts' | null;
}

/** The nine kinds of date and what each may be. None of them counts a window back from today but the role's limit. */
export const DATE_MEANING_RULES: Readonly<Record<DateMeaning, DateMeaningRule>> = {
	event: { floor: 'books', ceiling: 'now', roleLimit: true, shut: 'posts' },
	ourdoc: { floor: 'books', ceiling: 'now', roleLimit: true, shut: 'refuses' },
	theirdoc: { floor: 'records', ceiling: 'now', roleLimit: false, shut: 'posts' },
	plan: { floor: 'now', ceiling: 'horizon', roleLimit: false, shut: null },
	period: { floor: 'books', ceiling: 'over', roleLimit: false, shut: null },
	identity: { floor: null, ceiling: null, roleLimit: false, shut: null },
	validity: { floor: null, ceiling: null, roleLimit: false, shut: null },
	view: { floor: 'books_eve', ceiling: 'now', roleLimit: false, shut: null },
	ruledata: { floor: null, ceiling: null, roleLimit: false, shut: null },
};

/** A field: its meaning, how finely it keeps time, and only what differs from its meaning's rule. */
export interface DateField extends Partial<DateMeaningRule> {
	meaning: DateMeaning;
	grain: DateGrain;
	/** A claim: no older than the company's own policy for the person claiming (Q10). */
	claim?: true;
	/** How far ahead of today it may lie at most, by a rule of its own (`OWN_LIMITS`); a ceiling that comes sooner counts. */
	ownLimit?: OwnLimit;
	/** The level that says when it was keyed late (Settings › Date rules). */
	late?: DateLateKind;
	/** An empty box opens this many years back: a birth, so nobody pages through forty years. */
	opensYearsBack?: number;
	/**
	 * An end: a day picked for it means the whole of that day. A plan's must still lie ahead at the check, where a start of
	 * "now" may be a few minutes old by then.
	 */
	ends?: true;
	/** An end whose start is something that happened: the reason says that, not "the start". */
	startIs?: DateEvent;
	/**
	 * A moment that is copied to the minute from somewhere (an e-way bill's end on the portal), so its box offers every
	 * hour and minute. A plan is set to a quarter hour.
	 */
	exact?: true;
	/** Only a month's last day can be chosen: what it closes is closed a whole month at a time. */
	monthEnds?: true;
	/** The part of the books whose month locks count, for a field that always posts to the same one. */
	part?: BookPart;
	/** Refusals that keep the name they had before the date rules, so a screen or a script that knows it still does. */
	codes?: Partial<Record<DateWhy, string>>;
}

/**
 * Orders. The day an order was taken posts nothing: its money and its invoice have days of their own. So only the books'
 * start, today and a closed year limit it (the answer to "the order's own day", 26 Dec 2026), never a locked month or a
 * filed return. A parcel's own days are what happened: dispatch makes no invoice and moves no books, so no month lock
 * touches them, and nobody's rights shorten them, since no accountant could enter them instead. The day a customer asked
 * to wait for is a plan.
 */
const ORDER_FIELDS = {
	'order.orderedOn': { meaning: 'event', grain: 'day', roleLimit: false, shut: 'closed_year' },
	'order.shipOnOrAfter': { meaning: 'plan', grain: 'day' },
	'order.shippedOn': {
		meaning: 'event',
		grain: 'day',
		roleLimit: false,
		shut: null,
		late: 'delivery',
		codes: { before_event: 'shipped_on_before_order', after_today: 'shipped_on_after_today' },
	},
	'order.deliveredOn': {
		meaning: 'event',
		grain: 'day',
		roleLimit: false,
		shut: null,
		late: 'delivery',
		codes: { before_event: 'delivered_before_shipped' },
	},
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** Sale events: a start from now (one already past and not changed may stay) and an end within the horizon (Q16). */
const SALE_EVENT_FIELDS = {
	'saleEvent.startsAt': { meaning: 'plan', grain: 'moment' },
	'saleEvent.endsAt': { meaning: 'plan', grain: 'moment', ends: true },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * Money of an order or a customer: the day it moved, so never one still to come, and never before what it is about. A
 * shut month takes it all the same, on its first open day. Whoever records a dispute, a refund made in PayPal or the
 * courier's money posts by hand already, so no role limit shortens those.
 */
const MONEY = { meaning: 'event', grain: 'day', late: 'money', part: 'money' } as const satisfies DateField;
const BOOKS_MONEY = { ...MONEY, roleLimit: false } as const satisfies DateField;
const MONEY_FIELDS = {
	'payment.receivedOn': MONEY,
	// The bank's certificate for money from abroad: another party's paper, which posts nothing.
	'payment.firaDate': { meaning: 'theirdoc', grain: 'day', shut: null },
	'businessReceipt.receivedOn': MONEY,
	'paypalRefund.date': BOOKS_MONEY,
	'dispute.openedOn': BOOKS_MONEY,
	'dispute.closedOn': BOOKS_MONEY,
	'dispute.paidBackOn': BOOKS_MONEY,
	'dispute.writtenOffOn': BOOKS_MONEY,
	'courierClaim.receivedOn': { ...BOOKS_MONEY, part: 'journal' },
	// Our own entry, turned round on a day of its own: into no shut month, and no staff member further back than their days.
	'setOff.undoneOn': { meaning: 'ourdoc', grain: 'day', late: 'journals', part: 'journal' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** Money that left for a supplier. The refusal keeps the name these payments had for a day still to come. */
const PAID = {
	meaning: 'event',
	grain: 'day',
	late: 'money',
	part: 'purchases',
	codes: { after_today: 'paid_in_future' },
} as const satisfies DateField;
/** A supplier's own paper. */
const THEIR_BILL = {
	meaning: 'theirdoc',
	grain: 'day',
	late: 'supplierBills',
	part: 'purchases',
} as const satisfies DateField;
/** The day equipment was first used: any day up to today, also one before the books (an older asset taken in). */
const PUT_TO_USE = {
	meaning: 'event',
	grain: 'day',
	floor: null,
	roleLimit: false,
	shut: null,
} as const satisfies DateField;
/** An asset leaving the register: posted on its own day while that is open, else on the first open day. */
const ASSET_ENTRY = {
	meaning: 'event',
	grain: 'day',
	late: 'journals',
	part: 'journal',
} as const satisfies DateField;

/**
 * The books. Money, a voucher and a supplier's paper are never dated after today. A field whose route only somebody
 * with `accounts.post` may use has no role limit: that person is the one an older day would be sent to.
 */
const BOOKS_FIELDS = {
	// The ledger judges the books' start, the locks and a filed return itself, by the voucher's lines.
	'voucher.date': {
		meaning: 'ourdoc',
		grain: 'day',
		floor: null,
		roleLimit: false,
		shut: null,
		late: 'journals',
	},
	// The day the entry turns itself round: a plan, though one that may already be due when the voucher is keyed late.
	'voucher.reverseOn': {
		meaning: 'plan',
		grain: 'day',
		floor: null,
		codes: { before_event: 'voucher_problem:reverse_on_before_date' },
	},
	'voucherReversal.date': {
		meaning: 'ourdoc',
		grain: 'day',
		floor: null,
		roleLimit: false,
		shut: null,
		late: 'journals',
		codes: { before_event: 'voucher_problem:reverse_on_before_date' },
	},
	// A bill may come long after its goods: the day the goods came says whether it was keyed late.
	'purchase.billDate': { meaning: 'theirdoc', grain: 'day', part: 'purchases' },
	'purchase.goodsReceivedOn': {
		meaning: 'event',
		grain: 'day',
		late: 'supplierBills',
		part: 'purchases',
		codes: { after_today: 'received_in_future' },
	},
	'purchasePayment.paidOn': PAID,
	'purchaseOrder.expectedBy': { meaning: 'plan', grain: 'day', codes: { before_now: 'expected_in_past' } },
	'purchaseReturn.settledOn': {
		meaning: 'ourdoc',
		grain: 'day',
		late: 'supplierBills',
		part: 'purchases',
		codes: { before_event: 'settled_before_sent', after_today: 'settled_in_future' },
	},
	'purchaseReturn.noteDate': {
		meaning: 'theirdoc',
		grain: 'day',
		floor: null,
		shut: null,
		codes: { after_today: 'note_date_in_future' },
	},
	'selfInvoice.receivedOn': {
		meaning: 'event',
		grain: 'day',
		late: 'supplierBills',
		part: 'purchases',
		codes: { after_today: 'received_in_future' },
	},
	// The month the supply is for: never one after the day it was received.
	'selfInvoice.forMonth': { meaning: 'period', grain: 'month', ceiling: 'now' },
	// Money paid ahead of a bill is an advance until the bill's day; ahead of a supply whose tax is ours, one of its own.
	'selfInvoicePayment.paidOn': { ...PAID, codes: { ...PAID.codes, before_event: 'paid_before_received' } },
	'expenseBill.billDate': THEIR_BILL,
	'expenseBill.assetPutToUseOn': PUT_TO_USE,
	'expenseBillPayment.paidOn': PAID,
	'expenseBillSetOff.date': PAID,
	'expenseBillNote.date': {
		...THEIR_BILL,
		floor: null,
		codes: { before_event: 'expense_bill_note_before_bill', after_today: 'paid_in_future' },
	},
	// A provider bills a month from its last day on.
	'feeInvoice.month': { meaning: 'period', grain: 'month', ceiling: 'last_day' },
	'feeInvoice.date': THEIR_BILL,
	'supplierAdvance.paidOn': PAID,
	'supplierPrepaidUse.date': PAID,
	// The paper it settles keeps the entry's own day, so a shut month can't be chosen.
	'advanceUse.date': {
		...PAID,
		shut: 'refuses',
		codes: { ...PAID.codes, before_event: 'advance_before_bill' },
	},
	'businessSetOff.on': {
		meaning: 'ourdoc',
		grain: 'day',
		late: 'journals',
		part: 'journal',
		codes: { after_today: 'setoff_on_after_today' },
	},
	// A cheque that came and went back before the books start is in their opening balances: its day is true all the same.
	'businessReceipt.returnedOn': {
		meaning: 'event',
		grain: 'day',
		floor: null,
		part: 'money',
		codes: { before_event: 'bounce_before_receipt', after_today: 'bounce_in_future' },
	},
	// A balance the books opened with stands on their eve, whatever is locked since. Our own old invoice may be of any day.
	'partyOpening.billDate': { meaning: 'theirdoc', grain: 'day', shut: null },
	'partyOpening.date': { meaning: 'theirdoc', grain: 'day', floor: null, shut: null },
	// Agreed with the other side long ago, and often gone by: only the bill's own day limits it.
	'partyOpening.dueOn': {
		meaning: 'plan',
		grain: 'day',
		floor: null,
		ceiling: null,
		codes: { before_event: 'opening_due_before_bill' },
	},
	'partyOpeningPayment.paidOn': PAID,
	// Goods the shop held when the books started came on any day up to the one before; the load itself stands on that day.
	'openingStock.receivedOn': { meaning: 'theirdoc', grain: 'day', floor: null, shut: null },
	'bankTransfer.date': { meaning: 'event', grain: 'day', late: 'money', part: 'bank' },
	// The bank's own lines, kept as they came; what is posted for one follows the books' own months.
	'bankStatement.lineDate': { meaning: 'theirdoc', grain: 'day', floor: null, shut: null },
	// The books take an opening balance on their eve, or on the day an account was opened later: the ledger says so.
	'bankAccount.openingOn': { meaning: 'identity', grain: 'day', ceiling: 'now' },
	'bankAccount.maturesOn': { meaning: 'validity', grain: 'day' },
	// A payout before the books is in the bank's opening balance already. Those of their first days are for earlier sales.
	'settlement.date': { meaning: 'theirdoc', grain: 'day', floor: 'books', part: 'bank' },
	'settlement.salesDate': { meaning: 'event', grain: 'day', floor: null, roleLimit: false, shut: null },
	'cashSheet.depositDate': { meaning: 'event', grain: 'day', late: 'money', part: 'cash' },
	// Paid from the till today, whatever day is on the bill. A claim is booked on its day once it is approved, wherever the
	// months stand by then, so the claimant is told nothing of them.
	'petty.billDate': { ...THEIR_BILL, shut: null },
	'expenseClaim.spentOn': { meaning: 'event', grain: 'day', claim: true, roleLimit: false, shut: null },
	// Tax is paid for the running month too, from its first day on.
	'tdsChallan.month': { meaning: 'period', grain: 'month', ceiling: 'now' },
	'tdsChallan.paidOn': { ...PAID, part: 'journal' },
	// The day the tax department's statement was seen to show it: it posts nothing.
	'tdsReceivable.in26asOn': { meaning: 'theirdoc', grain: 'day', floor: null, shut: null },
	// What the income-tax portal says: true whatever is shut in the books.
	'tdsFiling.filedOn': { meaning: 'event', grain: 'day', floor: null, shut: null },
	'gstSetOff.paidOn': { meaning: 'event', grain: 'day', late: 'money', part: 'journal', roleLimit: false },
	// What the portal and the auditor say: true whatever is shut in the books.
	'gstFiling.filedOn': {
		meaning: 'event',
		grain: 'day',
		floor: null,
		shut: null,
		codes: { before_event: 'gst_filed_before_period_end', after_today: 'gst_filed_in_future' },
	},
	// Filed elsewhere, before the books: no first month.
	'gstOpening.lastPeriod': { meaning: 'period', grain: 'month', floor: null },
	// A bill of before the books whose goods came after them stands in an earlier month's 2B, so the books set no first.
	'gstr2b.month': { meaning: 'period', grain: 'month', floor: null },
	// The running month still takes sales, so only one that is over is closed or locked.
	'bookPeriod.month': { meaning: 'period', grain: 'month' },
	'yearClose.finalisedOn': {
		meaning: 'event',
		grain: 'day',
		shut: null,
		codes: { before_event: 'finalised_day_inside_year', after_today: 'finalised_day_in_future' },
	},
	// The true day a GSTIN was registered, however long ago, or a change still to come; its filed months stay as they were.
	'gstRegistration.from': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
	'gstRegistration.lutValidTill': { meaning: 'validity', grain: 'day' },
	// A demand can be about a time before these books: they record it, and the old year stays as it was.
	'govCorrection.month': { meaning: 'period', grain: 'month', floor: null },
	// A whole year or quarter is over; a notice about part of a running one names its month, which the refusal says.
	'govCorrection.year': {
		meaning: 'period',
		grain: 'year',
		floor: null,
		codes: { not_ended: 'gc_period_running' },
	},
	// The year a quarter lies in may still run: the quarter itself, by its last month, may not.
	'govCorrection.quarterYear': { meaning: 'period', grain: 'year', floor: null, ceiling: 'now' },
	'govCorrection.quarter': {
		meaning: 'period',
		grain: 'month',
		floor: null,
		codes: { not_ended: 'gc_period_running' },
	},
	'govCorrection.orderDate': {
		meaning: 'theirdoc',
		grain: 'day',
		floor: null,
		shut: null,
		codes: { after_today: 'gc_order_in_future' },
	},
	'govCorrection.appealOn': {
		meaning: 'event',
		grain: 'day',
		floor: null,
		shut: null,
		codes: { before_event: 'gc_appeal_before_order', after_today: 'gc_appeal_in_future' },
	},
	// Its entry is dated the day itself, so a shut month can't be chosen.
	'govCorrection.paidOn': {
		meaning: 'event',
		grain: 'day',
		late: 'money',
		part: 'journal',
		shut: 'refuses',
		codes: { after_today: 'gc_paid_in_future' },
	},
	// Nothing kept and nothing paid posts nothing: the books say whether an entry can go into the month.
	'govCorrection.decidedOn': {
		meaning: 'event',
		grain: 'day',
		shut: null,
		codes: { before_event: 'gc_decided_before_appeal', after_today: 'gc_decided_in_future' },
	},
	'asset.putToUseOn': PUT_TO_USE,
	'assetDisposal.on': {
		...ASSET_ENTRY,
		codes: {
			before_event: 'fixed_asset_disposed_before_use',
			before_books: 'asset_disposal_before_books',
			after_today: 'asset_disposal_in_future',
		},
	},
	'assetSaleNote.on': {
		...ASSET_ENTRY,
		codes: { before_event: 'asset_note_before_sale', after_today: 'asset_disposal_in_future' },
	},
	'assetCorrection.on': {
		...ASSET_ENTRY,
		codes: { before_event: 'asset_correction_before_use', after_today: 'asset_disposal_in_future' },
	},
	// The policy for what is put to use from that day on: a day gone by has assets charged under the one before it.
	'assetFirstMonth.from': {
		meaning: 'validity',
		grain: 'day',
		floor: 'now',
		codes: { before_now: 'asset_first_month_past' },
	},
	// Its entry is dated the month's last day, so the running month opens on that day.
	'depreciation.month': {
		meaning: 'period',
		grain: 'month',
		ceiling: 'last_day',
		codes: { before_books: 'depreciation_before_books' },
	},
	'recurring.startOn': { meaning: 'plan', grain: 'day' },
	// An end may be set to a day gone by: the entry has then stopped.
	'recurring.endOn': { meaning: 'plan', grain: 'day', floor: null },
	// The turnover of a year that is over; one from before the books decides the first year's TDS duty.
	'yearTurnover.financialYear': { meaning: 'period', grain: 'year', floor: null },
	// What stands in the books already says how far it can move (`booksStartMoveProblem`).
	'booksImport.startOn': { meaning: 'identity', grain: 'day' },
	// Balances looked at on a day.
	'booksView.asAt': { meaning: 'view', grain: 'day' },
	'booksView.month': { meaning: 'view', grain: 'month' },
	// A bill's own day may be long before the books.
	'purchaseDifference.billedOn': { meaning: 'view', grain: 'day', floor: null },
	'feeInvoiceList.month': { meaning: 'view', grain: 'month' },
	// Purchases and stock shut together, up to the end of a month that is over.
	'inventory.booksClosedUpTo': { meaning: 'period', grain: 'day', monthEnds: true },
	// Often after today, but also the day it truly was: what money already did says how far back it goes.
	'gatewayBank.from': { meaning: 'plan', grain: 'day', floor: 'books' },
	'paymentMethod.bankFrom': { meaning: 'plan', grain: 'day', floor: 'books' },
	'paymentMethod.movesOn': { meaning: 'plan', grain: 'day', floor: 'books' },
	// Stock can have been kept here before the books: a day with none yet shows none.
	'stockReport.asOn': { meaning: 'view', grain: 'day', floor: null, codes: { after_today: 'report_day_in_future' } },
	'stockReport.month': { meaning: 'view', grain: 'month', floor: null },
	// The law's own days, past and still to come: only entries for one thing may not overlap.
	'ruleData.validFrom': { meaning: 'ruledata', grain: 'day' },
	'ruleData.from': { meaning: 'ruledata', grain: 'day' },
	'ruleData.to': { meaning: 'ruledata', grain: 'day' },
	'ruleData.duePeriod': { meaning: 'ruledata', grain: 'month' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * An agreement with a business is a paper of both, as old as it is: it posts nothing, and each set-off made under it has
 * a day of its own. It may have ended already.
 */
const AGREEMENT_FIELDS = {
	'businessAgreement.signedOn': { meaning: 'theirdoc', grain: 'day', floor: null, shut: null },
	'businessAgreement.validUntil': { meaning: 'validity', grain: 'day' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** Money that left for a person or an office, on the day it left. */
const PAYROLL_PAYMENT = { meaning: 'event', grain: 'day', late: 'money', part: 'payroll' } as const;
const PAID_AFTER_TODAY = { after_today: 'paid_in_future' } as const;

/** Payroll's money (salaries with the Sales commission in them, bonus, statutory payments, staff advances). */
const PAYROLL_MONEY_FIELDS = {
	'payroll.paidOn': { ...PAYROLL_PAYMENT, codes: PAID_AFTER_TODAY },
	'payroll.bonusPaidOn': { ...PAYROLL_PAYMENT, codes: PAID_AFTER_TODAY },
	'payroll.statutoryPaidOn': {
		...PAYROLL_PAYMENT,
		codes: { ...PAID_AFTER_TODAY, before_event: 'statutory_paid_before_period' },
	},
	// Marking a return filed posts nothing. Its day stands for the day PF and ESI reached the fund where none was recorded.
	'payroll.statutoryFiledOn': { meaning: 'event', grain: 'day', shut: null },
	'payroll.advanceGivenOn': { ...PAYROLL_PAYMENT, codes: PAID_AFTER_TODAY },
	'payroll.advanceSettledOn': { ...PAYROLL_PAYMENT, codes: PAID_AFTER_TODAY },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * The papers the government's portals gave an order, and the carrier's own paper an e-way bill names (they post nothing,
 * so no month shuts them), and the counter's day.
 * A refund that came back is the company's own receipt: a month shut for it is refused, as its window says.
 */
const PORTAL_PAPER = { meaning: 'theirdoc', grain: 'day', shut: null } as const satisfies DateField;
/** The end of an e-way bill's validity to the minute, as the portal shows it. */
const PORTAL_END = { meaning: 'validity', grain: 'moment', ends: true, exact: true } as const satisfies DateField;
const ORDER_PAPER_FIELDS = {
	// The day the portal enabled the GSTIN, or will: it posts nothing, and it may lie ahead.
	'edocs.eInvoiceEnabledFrom': { meaning: 'validity', grain: 'day' },
	'eInvoice.ackDate': PORTAL_PAPER,
	'eWayBill.generatedOn': PORTAL_PAPER,
	'eWayBill.validUntil': { meaning: 'validity', grain: 'day', startIs: 'ewb_made' },
	'eWayBill.partBValidUntil': PORTAL_END,
	'eWayBill.extendedUntil': PORTAL_END,
	'eWayBill.transportDocDate': PORTAL_PAPER,
	'shippingBill.date': PORTAL_PAPER,
	'refundUndo.cameBackOn': { ...MONEY, shut: 'refuses' },
	'counterSummary.date': { meaning: 'view', grain: 'day' },
	// The day on the paper the customer holds: true whatever is shut by now (the counter's own note says where the books
	// and the return take it), and the cashier who enters the leaf is nobody to be held to a number of days. The money was
	// taken that day too, so it is judged late as money is.
	'paperLeaf.day': { meaning: 'event', grain: 'day', roleLimit: false, shut: null, late: 'money' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * Stock moved between locations. Needed by is a plan. Its e-way bill's two times are the portal's, to the minute. The
 * carrier's money for pieces lost on the way posts to the stock's part of the books, as every entry of a transfer does.
 */
const TRANSFER_FIELDS = {
	'transfer.neededBy': { meaning: 'plan', grain: 'day' },
	'transfer.ewayBillMadeAt': { ...PORTAL_PAPER, grain: 'moment', exact: true },
	'transfer.ewayBillValidUntil': { ...PORTAL_END, startIs: 'ewb_made' },
	'transfer.claimReceivedOn': { ...BOOKS_MONEY, part: 'stock' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * A gift card set to go at a moment: a plan of its buyer, still ahead when it is taken, and no further than its own limit
 * or the company's plans, whichever comes first. The refusal keeps the name a past one had, which the shop puts into words.
 */
const GIFT_CARD_FIELDS = {
	'giftCard.sendAt': {
		meaning: 'plan',
		grain: 'moment',
		ends: true,
		ownLimit: 'giftCardSent',
		codes: { before_now: 'gift_card_send_time_past' },
	},
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * A person on the payroll. A joining or a leaving may lie ahead (an offer, a notice), as far as plans go; what else limits
 * them is the person's own (core `employeeDays`). A birth and a chosen tax regime are facts of today or earlier. A year's
 * tax is declared for the running year or, ahead, for the next: income tax's own year, whichever month the books start in.
 */
const EMPLOYEE_FIELDS = {
	'employee.joinedOn': { meaning: 'identity', grain: 'day', ceiling: 'horizon' },
	'employee.leftOn': { meaning: 'identity', grain: 'day', ceiling: 'horizon' },
	'employee.dateOfBirth': { meaning: 'identity', grain: 'day', ceiling: 'now', opensYearsBack: 25 },
	'employee.taxYear': { meaning: 'validity', grain: 'year' },
	'employee.regimeChosenOn': { meaning: 'identity', grain: 'day', floor: 'records', ceiling: 'now' },
	'employee.leaveAsOf': { meaning: 'identity', grain: 'day', ceiling: 'now' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * A pay change may start in a month already paid (its difference goes with the next run) or ahead, as far as plans go;
 * whose pay it is says the rest. Somebody may have joined long before the books start.
 */
const PAY_CHANGE_FIELDS = {
	'payChange.from': {
		meaning: 'validity',
		grain: 'day',
		ceiling: 'horizon',
		codes: { before_event: 'revision_not_after_last', after_event: 'revision_after_leaving' },
	},
	'payChange.joinedBefore': { meaning: 'view', grain: 'day', floor: null },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * The payroll rules. A law is entered as soon as it is known, however far ahead it starts; a wage notice may have been in
 * force long before, and months already run stay as they were paid.
 */
const PAYROLL_RULES_FIELDS = {
	'payrollRules.from': {
		meaning: 'ruledata',
		grain: 'day',
		codes: { before_event: 'payroll_rules_before_approved' },
	},
	'payrollRules.wagesFrom': { meaning: 'ruledata', grain: 'day' },
	// The day printed on the State's paper. It may name a day long before or after it for the pay.
	'payrollRules.noticeDated': { meaning: 'theirdoc', grain: 'day', floor: null, shut: null },
	// In December the whole list of the next year is entered.
	'payrollRules.holiday': { meaning: 'ruledata', grain: 'day', ceiling: 'next_year' },
	// The example is somebody with a year behind them: who joined today has earned no leave yet.
	'payrollRules.triedJoiningOn': { meaning: 'view', grain: 'day', floor: null, ceiling: null, opensYearsBack: 1 },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * Attendance posts nothing; the month's own lock and its payroll run shut it, and each route asks them. Leave may lie
 * ahead, or be asked for after it was taken; a day of work never lies ahead, nor does a month of it.
 */
const ATTENDANCE_FIELDS = {
	'attendance.askedDay': {
		meaning: 'event',
		grain: 'day',
		floor: null,
		shut: null,
		roleLimit: 'attendanceStaffBackDays',
	},
	'attendance.changedDay': {
		meaning: 'event',
		grain: 'day',
		floor: null,
		shut: null,
		roleLimit: 'attendanceManagerBackDays',
	},
	'attendance.leaveDay': { meaning: 'plan', grain: 'day', floor: null, roleLimit: 'attendanceStaffBackDays' },
	'attendance.leaveDayFor': { meaning: 'plan', grain: 'day', floor: null, roleLimit: 'attendanceManagerBackDays' },
	'attendance.calendarDay': { meaning: 'plan', grain: 'day', floor: null },
	'attendance.month': { meaning: 'event', grain: 'month', floor: null, shut: null, roleLimit: false },
	'attendance.extraDay': { meaning: 'event', grain: 'day', floor: null, shut: null, roleLimit: false },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** What runs from a moment until another, from now on; a set is sold on whole days, today among them. */
const STARTS = { meaning: 'plan', grain: 'moment' } as const satisfies DateField;
const ENDS = { ...STARTS, ends: true } as const satisfies DateField;

const SHOP_PLAN_FIELDS = {
	'coupon.validFrom': STARTS,
	'coupon.validUntil': ENDS,
	'zoneRule.validFrom': STARTS,
	'zoneRule.validUntil': ENDS,
	'banner.startsAt': STARTS,
	'banner.endsAt': ENDS,
	'bundle.sellsFrom': { ...STARTS, grain: 'day' },
	'bundle.sellsUntil': { ...ENDS, grain: 'day' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** The pages of the shop: when a layout goes live and ends, and when a section or a picture of it shows. */
const PAGE_FIELDS = {
	'pageSwitch.from': STARTS,
	'pageSwitch.until': ENDS,
	'pageSection.from': STARTS,
	'pageSection.until': ENDS,
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** What the office plans on its other screens. */
const OFFICE_FIELDS = {
	// A post may carry the day it was first written or printed; one still to come is shown from that day.
	'blogPost.publishedAt': { ...STARTS, grain: 'day', floor: null },
	'shareLink.expiresAt': { ...ENDS, grain: 'day' },
	// Somebody already away may say since when.
	'vacation.startTime': { ...STARTS, grain: 'day', floor: null },
	'vacation.endTime': { ...ENDS, grain: 'day' },
	'inboxSearch.date': { meaning: 'view', grain: 'day', floor: null },
	// A country's rule may have been in force long before it is entered here, and may be known years ahead.
	'smsHours.from': { meaning: 'ruledata', grain: 'day' },
	'smsHours.to': { ...ENDS, grain: 'day', ceiling: null },
	'smsHours.tryDay': { meaning: 'ruledata', grain: 'day' },
	// A festival of any past year, for comparing with; the next one as far ahead as plans go.
	'insightSeason.from': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
	'insightSeason.to': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
	// Pinned to a day of the charts, which show nothing before the books and nothing to come.
	'insightNote.day': { meaning: 'event', grain: 'day', shut: null, roleLimit: false },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * Gift cards. A promotional card works on its last day, so today is the first it can be; an end is no plan, so only its
 * own limit ends it. A season is limited only for one year: one that comes back every year is made of days and months.
 */
const GIFT_CARD_ADMIN_FIELDS = {
	'giftCard.expiresOn': {
		meaning: 'validity',
		grain: 'day',
		floor: 'now',
		ownLimit: 'promotionalCard',
		codes: { before_now: 'gift_card_expiry_past' },
	},
	'occasionSeason.from': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
	'occasionSeason.to': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * Sales commission. A version is for the sales of its days: any past ones, since a sale of long ago still finds its rule,
 * and ahead as far as plans go. A condition may name any day at all, and a sale be tried on any.
 */
const COMMISSION_FIELDS = {
	'commissionRule.from': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
	'commissionRule.to': { meaning: 'validity', grain: 'day', ceiling: 'horizon' },
	'commissionRule.soldOn': { meaning: 'validity', grain: 'day' },
	'commissionRule.triedOn': { meaning: 'view', grain: 'day', floor: null, ceiling: null },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/**
 * The company's own facts. Its books may be set up to start some months ahead; a deed and a director's first day are what
 * was agreed or signed, however long ago.
 */
const COMPANY_FIELDS = {
	'company.booksStartOn': { meaning: 'identity', grain: 'day', ceiling: 'horizon' },
	'company.deedFrom': { meaning: 'identity', grain: 'day', ceiling: 'now' },
	'company.directorSince': { meaning: 'identity', grain: 'day', ceiling: 'now' },
	// Our own can be told ahead: the new one takes over by itself on its day. Somebody else's is known once it is so.
	'company.detailsFrom': { meaning: 'identity', grain: 'day', ceiling: 'horizon' },
	'location.detailsFrom': { meaning: 'identity', grain: 'day', ceiling: 'horizon' },
	'business.detailsFrom': { meaning: 'identity', grain: 'day', ceiling: 'now' },
	'employee.detailsFrom': { meaning: 'identity', grain: 'day', ceiling: 'now' },
} as const satisfies Partial<Record<DateFieldId, DateField>>;

/** Every date field and its rule. A field id with no rule here does not compile. */
export const DATE_FIELDS = {
	...ORDER_FIELDS,
	...SALE_EVENT_FIELDS,
	...MONEY_FIELDS,
	...BOOKS_FIELDS,
	...AGREEMENT_FIELDS,
	...PAYROLL_MONEY_FIELDS,
	...ORDER_PAPER_FIELDS,
	...TRANSFER_FIELDS,
	...GIFT_CARD_FIELDS,
	...EMPLOYEE_FIELDS,
	...PAY_CHANGE_FIELDS,
	...PAYROLL_RULES_FIELDS,
	...ATTENDANCE_FIELDS,
	...SHOP_PLAN_FIELDS,
	...PAGE_FIELDS,
	...OFFICE_FIELDS,
	...GIFT_CARD_ADMIN_FIELDS,
	...COMMISSION_FIELDS,
	...COMPANY_FIELDS,
} as const satisfies Record<DateFieldId, DateField>;

/** What a box has to know of its field before it asks for the limits: its grain, and whether it ends a range. */
export function dateFieldOf(id: DateFieldId): DateField {
	return DATE_FIELDS[id];
}

type FieldCodes = (typeof DATE_FIELDS)[DateFieldId] extends infer F
	? F extends { codes: infer C }
		? C[keyof C]
		: never
	: never;
/** The name a refusal goes by: the field's older one, or `date_` and the reason. */
export type DateRefusalCode = `date_${DateWhy}` | FieldCodes;

export function dateRefusalCode(id: DateFieldId, why: DateWhy): DateRefusalCode {
	const codes: Partial<Record<DateWhy, string>> = dateFieldOf(id).codes ?? {};
	return (codes[why] ?? `date_${why}`) as DateRefusalCode;
}
