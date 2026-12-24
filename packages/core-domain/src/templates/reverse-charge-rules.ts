import type {
	GstTaxpayerKind,
	Ledger,
	RcmChoice,
	SelfInvoice,
	SelfInvoiceRateLine,
	TaxRuleEntry,
} from '@saha-textile/contracts';

import { rolesOf } from '../ledger/roles';

/**
 * RS-RCM read for one buyer (audit A-03): whether an entry of the reverse-charge list makes a registered buyer of a kind
 * pay the GST. A composition buyer is left out of the entries whose notification leaves it out; an entry that says
 * nothing of its buyers (one written before the list did) is for every registered buyer. A buyer with no GST
 * registration pays none under reverse charge.
 */
export function reverseChargeFallsOn(
	entry: Pick<TaxRuleEntry, 'reverseCharge'>,
	buyer: GstTaxpayerKind | null,
): boolean {
	return buyer !== null && !entry.reverseCharge?.exceptBuyers.includes(buyer);
}

/** The roles an entry's service is booked to: the one it posts to first, then the others it names (R5-12). */
export function expenseRolesOf(entry: Pick<TaxRuleEntry, 'expenseRole' | 'alsoRoles'>): string[] {
	return [entry.expenseRole, ...(entry.alsoRoles ?? [])].filter((role): role is string => !!role);
}

/** The ledgers of the books an entry's service is booked to: those playing any of its roles. */
export function ledgersOfRule<T extends Pick<Ledger, 'systemKey' | 'roles'>>(
	entry: Pick<TaxRuleEntry, 'expenseRole' | 'alsoRoles'>,
	ledgers: readonly T[],
): T[] {
	const roles = expenseRolesOf(entry);
	return ledgers.filter((ledger) => rolesOf(ledger).some((role) => roles.includes(role)));
}

/**
 * An entry of the reverse-charge list as a form offers it and a self-invoice keeps it, with the set and version it came
 * from; null for one with no expense ledger to post to.
 */
export function rcmChoiceOf(entry: TaxRuleEntry, set: { code: string; version: number }): RcmChoice | null {
	if (!entry.expenseRole) return null;
	const { supplier, registeredPaper } = entry.reverseCharge ?? {};
	return {
		templateCode: set.code,
		templateVersion: set.version,
		key: entry.key,
		name: entry.name,
		code: entry.code,
		ratePercent: entry.ratePercent,
		expenseRole: entry.expenseRole,
		source: entry.source,
		...(supplier ? { supplier } : {}),
		...(registeredPaper ? { registeredPaper } : {}),
	};
}

/** The key of the list's entry for a service bought from a supplier outside India. */
export const IMPORT_OF_SERVICES = 'import_of_services';

/**
 * R5-32: that entry as an import's self-invoice keeps it, with the set and version it came from. The entry has no code,
 * rate or ledger of its own, so no form offers it (`rcmChoiceOf`): the codes are the bill's, the rate is the bill's when it
 * has only one (each stands in the self-invoice's `rateLines`), and the bill's own voucher books it, so the role is never
 * posted to.
 */
export function importChoiceOf(
	entry: TaxRuleEntry,
	set: { code: string; version: number },
	lines: readonly SelfInvoiceRateLine[],
): RcmChoice {
	const codes = [...new Set(lines.map((line) => line.code).filter(Boolean))];
	const [rate, ...others] = [...new Set(lines.map((line) => line.ratePercent))];
	return {
		templateCode: set.code,
		templateVersion: set.version,
		key: entry.key,
		name: entry.name,
		code: codes.join(', ') || entry.code,
		ratePercent: rate === undefined || others.length ? entry.ratePercent : rate,
		expenseRole: entry.expenseRole ?? 'indirect_expenses',
		source: entry.source,
	};
}

/**
 * NB-09: whether a rule covers a supply from this supplier. One registered for GST (`gstin`) charges the tax on its own
 * bill, except for the services the list puts on the buyer whoever supplies them (a goods transport agency, an
 * advocate). A rule that does not say whose supplies it is for is not read as covering a registered one.
 */
export function reverseChargeCovers(rule: Pick<RcmChoice, 'supplier'>, gstin: string | null | undefined): boolean {
	return !gstin || rule.supplier === 'any';
}

/** D6.4: whether the supplier's own bill stands in for our self-invoice: only a registered supplier's, by the rule. */
export function supplierBillStandsIn(
	rule: Pick<RcmChoice, 'registeredPaper'>,
	gstin: string | null | undefined,
): boolean {
	return !!gstin && rule.registeredPaper === 'supplier_bill';
}

/** What a self-invoice is called: its own number, or the supplier's bill that stands in for one; null while a draft. */
export function selfInvoiceName(invoice: Pick<SelfInvoice, 'number' | 'supplierBillNumber'>): string | null {
	return invoice.number ?? invoice.supplierBillNumber ?? null;
}
