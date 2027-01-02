import { z } from 'zod';

/**
 * The worklist (brief 26 WL1, WL2; approved 2026-11-26): every item waiting on a person, from anywhere in the admin.
 * Each row comes from its own place: what it needs (approve, fix, check), the area, what it says (a word and its
 * figures), who asked and since when, where it opens (the page and what to open there), and whether a tick or a
 * cross answers it in the row. Any later feature adds its own kind in the same shape.
 */
export const WorklistKind = z.enum([
	'attendance_change',
	'leave_asked',
	'payslip_blocking',
	'salary_below_minimum',
	'opening_leave_over_cap',
	'stock_approval',
	// Brief 26 PN4: a penalty correction asked for by a manager who may only ask.
	'penalty_correction',
	// Brief 26 N2: a transfer between locations to approve, and a staff expense claim to decide.
	'transfer_request',
	'expense_claim',
	// Brief 26 B7: a setup step still to finish (a location without a bank account, a State without payroll rules…).
	'setup',
	// Brief 26 B4, B5: cash above a location's limit; a deposit or move to approve; cash arriving to confirm.
	'cash_over_limit',
	'cash_deposit',
	'cash_move',
	'cash_receive',
	// Brief 26 N2: a page layout asked for review, a Go Live waiting for pictures, and a release asked of someone
	// holding a document open.
	'layout_review',
	'layout_waiting',
	'document_release',
	// Wallet brief W20 (approved 30 Nov): a PayPal dispute to confirm, and a write-off of what a customer owes after a
	// lost dispute, waiting for a super admin.
	'dispute_to_confirm',
	'write_off_to_approve',
	// How rule sets and templates install (owner-approved 12 Dec 2026, RI): a law update a release left for a person,
	// a newer chart or report version to install by hand, and a template the company's kind opens that was never
	// installed.
	'template_update_waiting',
	'template_update_available',
	'template_missing',
	// Order to Invoice brief, round 4 (approved 23 Dec 2026, picture 32): money held for a buyer, waiting for someone to
	// give it back or use it, and an order waiting for a manager to choose where it goes from.
	'money_held',
	'order_waiting',
	// A tax invoice on credit that nobody has sent to its buyer: its payment reminders start with that first send.
	'invoice_not_sent',
	// Audit A-13: an item with more pieces kept for orders at a location than the location has.
	'stock_below_zero',
	// Audit L-09 (built 23 Dec 2026): a refund whose gateway has given no answer for the set number of days.
	'refund_waiting',
	// Audit V-10 (owner, 24 Dec 2026): a bank account the books show below nothing, or past its overdraft limit.
	'bank_below_zero',
	// Audit IB-3: a voucher whose "Reverse on" day has gone by and whose reversal the books have not taken.
	'reversal_waiting',
	// A live product whose HSN gives no GST rate today: it would sell, and its tax invoice could not be made.
	'hsn_no_rate',
	// A live product whose measurement template was deleted: its made-to-measure options are off the shop.
	'addon_template_gone',
	// Work on a photo or its files that failed as often as it is tried; it is tried again every day.
	'photo_work_stuck',
	// A customer whom no message told that their email or phone number was changed; it is tried every day for two weeks.
	'customer_not_warned',
	// A bill of a micro or small supplier whose last day to be paid by law (MSMED Act 2006, s.15) is near or past.
	'pay_by_law',
	// Date page, round 4 (approved 31 Dec 2026): a paper invoice book with a leaf that nobody entered or marked cancelled.
	'paper_leaf_missing',
]);
export type WorklistKind = z.infer<typeof WorklistKind>;

export const WorklistRow = z.object({
	/** `<kind>:<the item's own id>`. */
	id: z.string(),
	kind: WorklistKind,
	/** `waiting`: a row of "Asked by me" (N1), still waiting on someone else. */
	needs: z.enum(['approve', 'fix', 'check', 'waiting']),
	/** N1: the tab the row is under. */
	area: z.enum(['attendance', 'payroll', 'stock', 'orders', 'purchases', 'content', 'access', 'accounts', 'setup']),
	params: z.record(z.string(), z.union([z.string(), z.number()])),
	askedBy: z.string().nullable(),
	/** The asker's name, for the Asked by column (payfix bug 7); `askedBy` stays the id "Asked by me" matches on. */
	askedByName: z.string().nullable().optional(),
	since: z.string(),
	open: z.object({ path: z.array(z.string()), query: z.record(z.string(), z.string()).default({}) }),
	/** ✓ ✕ in the row: a yes-or-no item. */
	answerable: z.boolean(),
});
export type WorklistRow = z.infer<typeof WorklistRow>;

/** ✕ asks for a reason, which reaches the asker. */
export const WorklistAnswer = z.object({ reason: z.string().trim().max(300).default('') });
export type WorklistAnswer = z.infer<typeof WorklistAnswer>;
