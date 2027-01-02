/**
 * Roles (accounts templates T1, owner-approved 2026-11-24): posting rules post to a role, never to a named ledger.
 * Which ledger or group plays a role is the company's books (installed from a template); this file holds only the list
 * of roles the engine knows and how a role is found. Today's system keys are the first roles, so books seeded before
 * roles existed resolve through their system keys.
 */

export interface RoleDefinition {
	key: string;
	/** A ledger is posted to; a group classifies (cash, bank). */
	target: 'ledger' | 'group';
	/** The documents that cannot post until the role has a ledger. */
	neededBy: readonly string[];
}

const ledger = (key: string, ...neededBy: string[]): RoleDefinition => ({ key, target: 'ledger', neededBy });
const group = (key: string): RoleDefinition => ({ key, target: 'group', neededBy: ['receipt', 'payment', 'contra'] });

/** Every role a posting rule uses today. */
export const ROLE_REGISTRY: readonly RoleDefinition[] = [
	ledger('sales', 'taxInvoice'),
	ledger('sales_returns', 'creditNote', 'debitNote'),
	ledger('output_cgst', 'taxInvoice', 'creditNote', 'debitNote'),
	ledger('output_sgst', 'taxInvoice', 'creditNote', 'debitNote'),
	ledger('output_igst', 'taxInvoice', 'creditNote', 'debitNote'),
	// The GST in a credit note issued after the s.34(2) deadline, which stays paid (date rules, QG). Its own document
	// types, so books without the ledger yet still post every other note (the ledger is made at first use).
	ledger('gst_borne_on_credit_notes', 'commercialCreditNote', 'commercialDebitNote'),
	ledger('input_cgst', 'inputTaxReversal', 'purchaseEntry', 'purchaseReturn', 'expenseBill'),
	ledger('input_sgst', 'inputTaxReversal', 'purchaseEntry', 'purchaseReturn', 'expenseBill'),
	ledger('input_igst', 'purchaseEntry', 'purchaseReturn', 'expenseBill', 'paypalRefund', 'paymentDispute'),
	ledger(
		'debtors_control',
		'taxInvoice',
		'creditNote',
		'debitNote',
		'creditNoteRefund',
		'receipt',
		'paypalRefund',
		'paymentDispute',
	),
	ledger('customer_advances', 'taxInvoice', 'refundVoucher', 'receipt', 'paypalRefund', 'paymentDispute'),
	// The customer wallet (owner, 29 Nov 2026): refunds of PayPal payments in, spends on orders out. Its own document
	// types, so books without the ledger yet still post every other refund (the ledger is made at first use).
	ledger('customer_wallet', 'walletRefund', 'walletSpend'),
	// The PayPal mark-up given back into the wallet when a cancel is our fault or the courier's (CA A2.10), our cost;
	// made at first use in books set up before CH-COMMON v11.
	ledger('paypal_markup_refunded', 'walletRefund'),
	ledger('cost_of_goods_sold', 'taxInvoice', 'creditNote', 'debitNote'),
	ledger('stock_in_hand', 'taxInvoice', 'creditNote', 'debitNote', 'purchaseEntry', 'purchaseReturn'),
	ledger('stock_loss', 'inputTaxReversal'),
	ledger('rounding_off', 'taxInvoice', 'creditNote', 'debitNote', 'purchaseEntry', 'purchaseReturn'),
	ledger('gateway_clearing', 'refundVoucher', 'creditNoteRefund', 'receipt', 'paypalRefund', 'paymentDispute'),
	// "Refunded in PayPal" (wallet brief W11, CA A2.5 (a)): PayPal's fee, and the gap between what was owed and what
	// PayPal debited.
	ledger('gateway_charges', 'paypalRefund', 'paymentDispute'),
	ledger('exchange_difference', 'paypalRefund', 'paymentDispute'),
	// Payment disputes and chargebacks (30 Nov 2026, agreed with the accounts chat): the gateway's hold, what a customer
	// owes after a lost dispute, and what is written off. Made at first use in books set up earlier.
	ledger('gateway_dispute_held', 'paymentDispute'),
	ledger('chargeback_receivable', 'paymentDispute', 'chargebackRecovery', 'chargebackWriteOff'),
	ledger('bad_debts', 'chargebackWriteOff'),
	// A-11: payout rows matched to no payment, until their payment is found. Its own document type, so books without the
	// ledger yet still post every other payout (the ledger is made at first use).
	ledger('payouts_not_matched', 'settlementMatch'),
	ledger('upi_card_clearing', 'receipt'),
	ledger('cod_receivable', 'receipt'),
	ledger(
		'creditors_control',
		'selfInvoice',
		'paymentVoucher',
		'purchaseEntry',
		'purchaseReturn',
		'supplierPayment',
		'expenseBill',
	),
	ledger('input_gst_rcm', 'selfInvoice'),
	ledger('rcm_payable', 'selfInvoice'),
	ledger('cash', 'paymentVoucher', 'supplierPayment'),
	group('cash_in_hand'),
	group('bank_accounts'),
	group('bank_od'),
	// Cash (accounts brief O): settling a difference, petty expenses and staff claims.
	ledger('staff_advance', 'cashSettlement'),
	ledger('cash_short_over', 'cashSettlement'),
	ledger('cash_over_suspense', 'cashSettlement'),
	ledger('other_income', 'cashSettlement', 'courierClaim', 'paypalCancelCharge'),
	ledger('loss_by_theft', 'cashSettlement'),
	ledger('counterfeit_loss', 'cashSettlement'),
	ledger('insurance_claim_receivable', 'cashSettlement'),
	ledger('employee_payable', 'expenseClaim'),
	{ key: 'petty_expenses', target: 'group', neededBy: ['pettyExpense'] },
];

interface RoleHolder {
	id: string;
	systemKey: string | null;
	roles?: readonly string[];
	active?: boolean;
}

/** The roles an installed ledger or group plays: its own list, else the role its system key names. */
export function rolesOf(holder: Pick<RoleHolder, 'systemKey' | 'roles'>): string[] {
	if (holder.roles?.length) return [...holder.roles];
	return holder.systemKey ? [holder.systemKey] : [];
}

/**
 * The one active ledger (or group) playing a role. Refused with `role_not_mapped:<role>` when none does, and with
 * `role_ambiguous:<role>` when several do, so a posting never guesses.
 */
export function resolveRole<T extends RoleHolder>(holders: readonly T[], role: string): T {
	const found = holders.filter((h) => h.active !== false && rolesOf(h).includes(role));
	if (found.length > 1) throw new Error(`role_ambiguous:${role}`);
	const [only] = found;
	if (!only) throw new Error(`role_not_mapped:${role}`);
	return only;
}

/** The roles a document needs that the books don't map yet (checked before a template is published or installed). */
export function missingRoles(
	chart: { ledgers: readonly RoleHolder[]; groups: readonly RoleHolder[] },
	documentType: string,
): string[] {
	return ROLE_REGISTRY.filter((role) => role.neededBy.includes(documentType))
		.filter((role) => {
			const holders = role.target === 'ledger' ? chart.ledgers : chart.groups;
			return !holders.some((h) => h.active !== false && rolesOf(h).includes(role.key));
		})
		.map((role) => role.key);
}

/** The roles list of a ledger that plays none (an empty list would fall back to its system key). */
export const PLAYS_NO_ROLE = 'none';

/** AT4: the roles a ledger plays once it also plays this one. */
export function withRole(holder: Pick<RoleHolder, 'systemKey' | 'roles'>, role: string): string[] {
	return [...new Set([...rolesOf(holder).filter((r) => r !== PLAYS_NO_ROLE), role])];
}

/** AT4: the roles a ledger plays once another ledger takes this one over. */
export function withoutRole(holder: Pick<RoleHolder, 'systemKey' | 'roles'>, role: string): string[] {
	const roles = rolesOf(holder).filter((r) => r !== role);
	return roles.length ? roles : [PLAYS_NO_ROLE];
}
