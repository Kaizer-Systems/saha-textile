import { CREDIT_NOTE_GST_BORNE } from '../invoicing/credit-note-rules';

/**
 * The roles payroll gives the expense ledgers it makes (owner, 29 Nov 2026: the company profit and loss lists every
 * expense ledger). Payroll finds its ledger by the role first, so a renamed ledger is still the same one.
 */
export const PAYROLL_EXPENSE_ROLES = {
	salaries: 'payroll_salaries',
	employerPf: 'employer_pf',
	employerEsi: 'employer_esi',
	employerLwf: 'employer_lwf',
	gratuity: 'gratuity_expense',
	bonus: 'bonus_expense',
	reimbursements: 'staff_reimbursements',
} as const;

/**
 * Sales commission (Salesman and commission brief, S9; CA round 4 X1.1): an expense on the sale day, under employee
 * benefits, and a "Commission on hold" liability (Provisions) until payroll pays it. Both are made the first time
 * something posts to them, as the payroll ledgers are.
 */
export const COMMISSION_LEDGERS = {
	expense: { role: 'sales_commission', name: 'Sales commission', group: 'indirect_expenses' },
	onHold: { role: 'commission_on_hold', name: 'Commission payable — on hold', group: 'provisions' },
} as const;

/**
 * Roles a ledger may not play yet in a company's books: payroll's expense heads, composition tax and bad debts are made
 * the first time something posts there, and the petty expense heads, theft and counterfeit losses and transit loss came
 * with later versions of the shared chart. A report may name them before any ledger plays them; until one does, the
 * source adds up nothing, which is exact, so it is not a missing source.
 */
export const FIRST_USE_ROLES: ReadonlySet<string> = new Set([
	...Object.values(PAYROLL_EXPENSE_ROLES),
	// Sales commission's expense and its on-hold liability, made at the first commission (S9).
	COMMISSION_LEDGERS.expense.role,
	COMMISSION_LEDGERS.onHold.role,
	'composition_tax',
	'bad_debts',
	// Made at the first wallet refund or dispute (orders, 29–30 Nov 2026).
	'customer_wallet',
	'gateway_dispute_held',
	'chargeback_receivable',
	// A-11: payout rows matched to no payment (PAYOUTS_NOT_MATCHED), made when the first one is booked. No chart holds it,
	// so it isn't in ROLE_REGISTRY: a role there must have a ledger in every chart a person publishes.
	'payouts_not_matched',
	// The PayPal mark-up refunded into the wallet on our fault (CA A2.10), made at the first such refund.
	'paypal_markup_refunded',
	// The GST in a commercial credit note (QG), made when the first one is issued.
	CREDIT_NOTE_GST_BORNE.role,
	'petty_expenses',
	'loss_by_theft',
	'counterfeit_loss',
	'transit_loss',
	// Revision 8 (E1): each payment gateway's own clearing, made when its bank is first chosen.
	'gateway_clearing_ccavenue',
	'gateway_clearing_razorpay',
	'gateway_clearing_paypal',
	// Revision 9 (F7): every payment method's clearing, made the first time a payment waits in it.
	'payment_method_clearing',
	// Audit fix F-19 (12 Dec 2026): interest and damages paid for paying PF, ESI, professional tax, the welfare fund or
	// TDS late, made the first time one is paid.
	'late_payment_interest',
	'late_payment_damages',
	// Government corrections (E7, 19 Dec 2026): CH-COMMON v13's ledgers, made the first time a correction posts there in
	// books set up before it (GOV_CORRECTION_LEDGERS), and its Prior-period items group, which such books lack until
	// they install v13 (their prior-period ledgers sit under Indirect expenses meanwhile).
	'prior_period_items',
	'tax_earlier_years',
	'gst_earlier_periods',
	'tds_earlier_periods',
	'interest_on_taxes',
	'late_fees',
	'penalties',
	'tax_paid_under_protest',
	'tax_refund_due',
	'tax_demands_payable',
	'interest_on_tax_refunds',
]);

/** F-19: the ledgers interest and damages on late statutory payments go to, made at first use. */
export const LATE_PAYMENT_LEDGERS = {
	interest: {
		role: 'late_payment_interest',
		name: 'Interest on late statutory payments',
		group: 'indirect_expenses',
	},
	damages: { role: 'late_payment_damages', name: 'Damages on late statutory payments', group: 'indirect_expenses' },
} as const;
