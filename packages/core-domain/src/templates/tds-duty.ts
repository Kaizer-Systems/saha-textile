import type { DeductorClass, TaxRuleEntry, TdsSectionFromUs, YearTurnover } from '@saha-textile/contracts';

import { type RuleScope, entriesInForce, entryInForce } from './rule-lookup';

/**
 * MC-01 (owner, 12 Dec 2026: "for both situations … less than and greater than 1Cr cases and any other slabs applicable
 * in general for any type of business/company and for specific company types"): whether the company has to deduct
 * under a TDS entry, read from the entry's deductor test and the preceding year's confirmed turnover. Firms, LLPs and
 * companies deduct under 194A, 194C, 194H, 194-I and 194J always; an individual only when the preceding year's turnover
 * crossed RS-LIMITS' limits; 194M and 194-IB fall to an individual with no duty under those. Nothing here names a
 * section, an amount or a kind: they are all in the rule data.
 */

/** Why the company has (or has no) duty under an entry. */
export type TdsDutyBasis =
	| 'always'
	| 'turnover_above'
	| 'turnover_not_above'
	/** The preceding year's turnover is not confirmed: the duty is taken as owed until it is. */
	| 'turnover_unconfirmed'
	/** The installed limits set has none of the named limits (an older version): the duty is taken as owed. */
	| 'limit_unknown'
	| 'liable_under_other'
	| 'not_liable_under_other';

export interface TdsDuty {
	liable: boolean;
	basis: TdsDutyBasis;
}

/** What the deductor test reads: who deducts, the preceding year's turnover and the limits in force. */
export interface DeductorFacts {
	deductor: DeductorClass;
	/** The preceding financial year's confirmed turnover; null while it is not confirmed. */
	turnover: Pick<YearTurnover, 'businessINR' | 'professionINR'> | null;
	/** The limits rule set's entries (RS-LIMITS), all of them: the test takes those in force on the day. */
	limits: readonly TaxRuleEntry[];
}

/**
 * Whether the preceding year's turnover crossed any named limit in force on the day: each limit's `code` names the
 * turnover it measures (`business`, `profession`). A named limit not in force on the day is not crossed.
 */
function crossed(limitKeys: readonly string[], facts: DeductorFacts, day: string): boolean {
	const turnover = facts.turnover as NonNullable<DeductorFacts['turnover']>;
	return limitKeys.some((key) => {
		const limit = entryInForce(facts.limits, key, day);
		if (!limit || limit.limitINR === null) return false;
		const figure = limit.code === 'profession' ? turnover.professionINR : turnover.businessINR;
		return figure > limit.limitINR;
	});
}

/**
 * The company's duty under one TDS entry on a day. `entries` are the TDS set's entries (for `not_liable_under`, the
 * duty under the named entries in force on the day for the same deductor).
 */
export function tdsDuty(
	entry: TaxRuleEntry,
	entries: readonly TaxRuleEntry[],
	facts: DeductorFacts,
	day: string,
	seen: ReadonlySet<string> = new Set(),
): TdsDuty {
	const test = entry.tds?.test ?? { test: 'always' as const };
	if (test.test === 'always') return { liable: true, basis: 'always' };
	if (test.test === 'prev_year_turnover_above') {
		if (!test.limits.some((key) => facts.limits.some((limit) => limit.key === key)))
			return { liable: true, basis: 'limit_unknown' };
		if (!facts.turnover) return { liable: true, basis: 'turnover_unconfirmed' };
		return crossed(test.limits, facts, day)
			? { liable: true, basis: 'turnover_above' }
			: { liable: false, basis: 'turnover_not_above' };
	}
	// A loop between entries naming each other is a data error the publishing check refuses; here it counts as no duty.
	const looking = new Set([...seen, entry.key]);
	const scope = { deductor: facts.deductor };
	const liableElsewhere = test.keys.some((key) =>
		entriesInForce(entries, day)
			.filter((other) => other.key === key && !looking.has(other.key) && forDeductor(other, scope.deductor))
			.some((other) => tdsDuty(other, entries, facts, day, looking).liable),
	);
	return liableElsewhere
		? { liable: false, basis: 'liable_under_other' }
		: { liable: true, basis: 'not_liable_under_other' };
}

/** Whether an entry is for a deductor class (none listed = every class). */
export function forDeductor(entry: TaxRuleEntry, deductor: DeductorClass): boolean {
	const deductors = entry.tds?.deductors ?? null;
	return deductors === null || deductors.includes(deductor);
}

/** A TDS section a payment can deduct under, with the company's duty under it on the day. */
export interface TdsSection {
	entry: TaxRuleEntry;
	duty: TdsDuty;
}

/** Whether an entry is the company's own to deduct or collect under, not one others only deduct from it. */
const isOurs = (entry: TaxRuleEntry): boolean => entry.tds?.deductedFrom !== 'us';

/**
 * MC-01: the sections a payment of a day can deduct under for the company (entries that deduct, in force on the day, for
 * its kind and deductor class), each with whether the company has to deduct and why. Higher-rate and collection entries
 * are not sections; read them with `tdsEntriesOf`. Nor is one only ever deducted from the company (`deductedFrom`);
 * `tdsSectionsFromUs` reads those.
 */
export function tdsSectionsFor(
	entries: readonly TaxRuleEntry[],
	facts: DeductorFacts,
	day: string,
	scope: RuleScope,
): TdsSection[] {
	return entriesInForce(entries, day, { ...scope, deductor: facts.deductor })
		.filter((entry) => (entry.tds?.effect ?? 'deduct') === 'deduct' && isOurs(entry))
		.map((entry) => ({ entry, duty: tdsDuty(entry, entries, facts, day) }));
}

/** The entries of one effect (`higher_rate`, `collect`) in force on a day for the company. */
export function tdsEntriesOf(
	entries: readonly TaxRuleEntry[],
	effect: 'deduct' | 'collect' | 'higher_rate',
	day: string,
	scope: RuleScope,
): TaxRuleEntry[] {
	return entriesInForce(entries, day, scope).filter(
		(entry) => (entry.tds?.effect ?? 'deduct') === effect && isOurs(entry),
	);
}

/**
 * What a customer pays a shop for, by the keys of the TDS sections rule set, the most common first: goods, work on a
 * contract, fees, commission. Which section each is on a day, and its words, are the rule set's alone.
 */
const PAID_TO_US: readonly string[] = [
	'purchase_of_goods',
	'contractor_individual_payment',
	'contractor_individual_year',
	'contractor_other_payment',
	'contractor_other_year',
	'professional_fees',
	'technical_fees',
	'commission',
];

/**
 * Revision 10, H7: the sections a customer can have deducted under from what it paid us on a day, in every deductor
 * class (the customer is the deductor, not the company): what it pays a shop for, then the sections only ever deducted
 * from the company. Two entries of one section (its payment and year limits, its two deductor classes) are one line,
 * under the first one's key. The same key stands on both sides of 1 April 2026, so a picked section is found again under
 * its new number when the day changes.
 */
export function tdsSectionsFromUs(entries: readonly TaxRuleEntry[], day: string): TdsSectionFromUs[] {
	const deducted = entriesInForce(entries, day).filter((entry) => (entry.tds?.effect ?? 'deduct') === 'deduct');
	const lines = new Map<string, TdsSectionFromUs>();
	for (const { key, name, code } of [
		...PAID_TO_US.flatMap((paidFor) => deducted.filter((entry) => entry.key === paidFor)),
		...deducted.filter((entry) => !isOurs(entry)),
	])
		if (!lines.has(`${code}|${name}`)) lines.set(`${code}|${name}`, { key, name, code });
	return [...lines.values()];
}
