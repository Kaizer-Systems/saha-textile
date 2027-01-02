import type {
	BusinessKind,
	DeductorClass,
	RuleEntryRef,
	RuleImpact,
	RuleImpactRow,
	RuleTestDate,
	TaxRuleEntry,
} from '@saha-textile/contracts';

/**
 * F-01 (owner, 12 Dec 2026): "multiple rules for the same thing may be co-existent in the system with different
 * boundary dates". A rule set's entries each carry the dates the law was in force (`from`, `to`) and apply to a document
 * by the DOCUMENT's own date, never by the day a version was published and never by today. Entries for the same thing
 * (same key, code and scope) may co-exist with different dates but never overlap, so a past year still open for
 * correction keeps its own rules while a new year's change applies from its own date.
 */

/** Who a look-up is for: the company's kind, its deductor class (TDS) and a State (State-wise rules). */
export interface RuleScope {
	kind: BusinessKind;
	deductor?: DeductorClass | null;
	state?: string | null;
}

/** Whether an entry is law on a day. */
export function inForceOn(entry: Pick<TaxRuleEntry, 'from' | 'to'>, day: string): boolean {
	return entry.from <= day && (entry.to === null || entry.to >= day);
}

/** Whether an entry is for a scope: its kinds, deductor classes and States (none listed = all). */
export function entryInScope(entry: TaxRuleEntry, scope: RuleScope): boolean {
	if (entry.kinds !== null && !entry.kinds.includes(scope.kind)) return false;
	const deductors = entry.tds?.deductors ?? null;
	if (deductors !== null && scope.deductor && !deductors.includes(scope.deductor)) return false;
	const states = statesOf(entry);
	return !(states.length && scope.state && !states.includes(scope.state));
}

/** The States an entry is for: its own list, or a due-date rule's (none = every State). */
function statesOf(entry: TaxRuleEntry): readonly string[] {
	return entry.states ?? entry.due?.states ?? [];
}

/** The entries in force on a document's day, for a scope when one is given, in the set's order. */
export function entriesInForce(entries: readonly TaxRuleEntry[], day: string, scope?: RuleScope): TaxRuleEntry[] {
	return entries.filter((entry) => inForceOn(entry, day) && (!scope || entryInScope(entry, scope)));
}

/**
 * The one entry of a key (and code, when given) in force on a document's day for a scope, or null. For a key that is a
 * list (the non-GST headings, the GST rates) read `entriesInForce` and keep the key's entries instead.
 */
export function entryInForce(
	entries: readonly TaxRuleEntry[],
	key: string,
	day: string,
	scope?: RuleScope,
	code?: string,
): TaxRuleEntry | null {
	return (
		entriesInForce(entries, day, scope).find(
			(entry) => entry.key === key && (code === undefined || entry.code === code),
		) ?? null
	);
}

/**
 * F-01 (second pass): the one entry of a key in force on the day the law tests it on, which the caller names: a GST rate
 * on the time of supply, s.16(4) on the supplier's invoice date, s.40A(3) on the day the cash moved, TDS on the earlier
 * of credit or payment (`tdsTestDay`). Refused with `rule_test_date:<key>:<the entry's test date>` when the caller passes
 * another kind of day, so a posting date or today can never stand in for the law's day by mistake.
 */
export function entryTestedOn(
	entries: readonly TaxRuleEntry[],
	key: string,
	on: { date: RuleTestDate; day: string },
	scope?: RuleScope,
	code?: string,
): TaxRuleEntry | null {
	const entry = entryInForce(entries, key, on.day, scope, code);
	if (entry?.testedOn && entry.testedOn !== on.date) throw new Error(`rule_test_date:${key}:${entry.testedOn}`);
	return entry;
}

/** TDS is tested on the earlier of the day the amount was credited in the books and the day it was paid. */
export function tdsTestDay(creditedOn: string | null, paidOn: string | null): string | null {
	const days = [creditedOn, paidOn].filter((day): day is string => !!day).sort();
	return days[0] ?? null;
}

/** What makes two entries "the same thing": key, code and the scope they are for (kinds, deductors, States…). */
function scopeOf(entry: TaxRuleEntry) {
	return {
		kinds: entry.kinds,
		deductors: entry.tds?.deductors ?? null,
		effect: entry.tds?.effect ?? null,
		states: statesOf(entry),
		scheme: entry.due?.scheme ?? null,
		period: entry.due?.period ?? null,
		months: entry.due?.months ?? [],
		sections: entry.due?.sections ?? [],
		returnType: entry.due?.returnType ?? null,
		field: entry.field ? `${entry.field.documents}:${entry.field.line}` : null,
		band: entry.hsnRate,
	};
}

/** Two price bands share a price (no band = every price). */
function bandsMeet(a: TaxRuleEntry['hsnRate'], b: TaxRuleEntry['hsnRate']): boolean {
	if (!a || !b) return true;
	const low = (band: NonNullable<TaxRuleEntry['hsnRate']>) => band.aboveINR ?? -1;
	const high = (band: NonNullable<TaxRuleEntry['hsnRate']>) => band.upToINR ?? Number.POSITIVE_INFINITY;
	return low(a) < high(b) && low(b) < high(a);
}

/** Two lists meet: either is "all" (null or empty) or they share an item. */
const meet = <T>(a: readonly T[] | null, b: readonly T[] | null) =>
	!a?.length || !b?.length || a.some((item) => b.includes(item));

/** Whether two entries are for the same thing in an overlapping scope (so their dates must not overlap). */
export function sameThing(a: TaxRuleEntry, b: TaxRuleEntry): boolean {
	if (a.key !== b.key || a.code !== b.code) return false;
	const x = scopeOf(a);
	const y = scopeOf(b);
	return (
		meet(x.kinds, y.kinds) &&
		meet(x.deductors, y.deductors) &&
		x.effect === y.effect &&
		meet(x.states, y.states) &&
		(x.scheme === null || y.scheme === null || x.scheme === y.scheme) &&
		x.period === y.period &&
		meet(x.months, y.months) &&
		meet(x.sections, y.sections) &&
		x.returnType === y.returnType &&
		x.field === y.field &&
		bandsMeet(x.band, y.band)
	);
}

/** Whether two entries' law dates share a day. */
export function datesOverlap(a: Pick<TaxRuleEntry, 'from' | 'to'>, b: Pick<TaxRuleEntry, 'from' | 'to'>): boolean {
	return a.from <= (b.to ?? '9999-12-31') && b.from <= (a.to ?? '9999-12-31');
}

/** F-01's publishing check: the keys of entries for the same thing whose law dates overlap. */
export function overlappingKeys(entries: readonly TaxRuleEntry[]): string[] {
	const keys = new Set<string>();
	entries.forEach((a, i) =>
		entries.slice(i + 1).forEach((b) => {
			if (sameThing(a, b) && datesOverlap(a, b)) keys.add(a.key);
		}),
	);
	return [...keys];
}

/** F-01: the reference a document keeps to the entry it used (`entry` must be one of `entries`, by identity). */
export function ruleRef(
	setCode: string,
	version: number,
	entries: readonly TaxRuleEntry[],
	entry: TaxRuleEntry,
): RuleEntryRef {
	return { setCode, version, entry: entries.indexOf(entry), key: entry.key, code: entry.code, from: entry.from };
}

/** The entry a reference names in its version's entries, or null when the version no longer has it there. */
export function entryOfRef(entries: readonly TaxRuleEntry[], ref: RuleEntryRef): TaxRuleEntry | null {
	const entry = entries[ref.entry];
	return entry && entry.key === ref.key && entry.from === ref.from && entry.code === ref.code ? entry : null;
}

/** What a document's figures read from an entry: everything but its name, source and review state. */
function figures(entry: TaxRuleEntry): string {
	return JSON.stringify([
		entry.code,
		entry.ratePercent,
		entry.expenseRole,
		entry.alsoRoles ?? null,
		entry.limitINR,
		entry.limitPer,
		entry.due,
		entry.days,
		entry.count,
		entry.month,
		entry.window,
		entry.tds,
		entry.field,
		entry.hsnRate,
		entry.reverseCharge ?? null,
		entry.challan ?? null,
	]);
}

/** Whether two entries give a document the same figures. */
export function sameFigures(a: TaxRuleEntry, b: TaxRuleEntry): boolean {
	return figures(a) === figures(b);
}

/**
 * The law-date span a newer version changes against an older one: from the first day to the last day of any entry it
 * adds, removes or changes, or null when the figures are the same throughout.
 */
export function changedSpan(
	before: readonly TaxRuleEntry[],
	after: readonly TaxRuleEntry[],
): { from: string; to: string | null } | null {
	const same = (a: TaxRuleEntry, list: readonly TaxRuleEntry[]) =>
		list.some((b) => b.key === a.key && b.from === a.from && b.to === a.to && sameFigures(a, b) && sameThing(a, b));
	const moved = [...before.filter((a) => !same(a, after)), ...after.filter((a) => !same(a, before))];
	if (!moved.length) return null;
	const from = moved.map((e) => e.from).sort()[0] as string;
	const to = moved.some((e) => e.to === null)
		? null
		: (moved
				.map((e) => e.to as string)
				.sort()
				.at(-1) as string);
	return { from, to };
}

/** A document that read a rule entry, as the area that keeps the document reports it (F-01). */
export interface RuleUse {
	documentType: string;
	documentId: string;
	number: string | null;
	date: string;
	ref: RuleEntryRef;
	/** The document's period is filed or locked (its own area knows: a GST return filed, a payroll month filed). */
	locked: boolean;
}

/**
 * F-01: an area that keeps documents with a `RuleEntryRef` reports those that read a rule set within a span of days, so
 * a newer version's effect can be listed before anyone recomputes anything.
 */
export interface RuleUseSource {
	/**
	 * RI: the rule sets whose every use this source reports. A release installs a newer version that changes days
	 * already past only when a source names the set, so name a set only when every area reading it reports through a
	 * source; absent, the source reports every set.
	 */
	readonly sets?: readonly string[];
	usesOf(setCode: string, span: { from: string; to: string | null }): Promise<RuleUse[]>;
}

/**
 * F-01: what a candidate version of a rule set would change: each document that read the set is looked up again in the
 * candidate by its own day and the key and code it used; a document whose entry would give other figures (or none) is
 * listed when its period is open, and counted as kept when its period is filed or locked, once however many of the set's
 * entries it read. Nothing is recomputed.
 */
export function ruleImpact(input: {
	setCode: string;
	version: number;
	candidate: readonly TaxRuleEntry[];
	/** Every version's entries, by version, so each use's own entry is found. */
	versions: ReadonlyMap<number, readonly TaxRuleEntry[]>;
	uses: readonly RuleUse[];
	scope: RuleScope;
	/** Months (`YYYY-MM`) locked in the books: their documents keep their figures. */
	lockedMonths: ReadonlySet<string>;
}): RuleImpact {
	const documents: RuleImpactRow[] = [];
	const kept = new Set<string>();
	for (const use of input.uses) {
		if (use.ref.setCode !== input.setCode) continue;
		const used = entryOfRef(input.versions.get(use.ref.version) ?? [], use.ref);
		const next = entriesInForce(input.candidate, use.date, input.scope).find(
			(entry) => entry.key === use.ref.key && entry.code === use.ref.code,
		);
		if (used && next && sameFigures(used, next)) continue;
		if (use.locked || input.lockedMonths.has(use.date.slice(0, 7))) {
			kept.add(`${use.documentType}:${use.documentId}`);
			continue;
		}
		documents.push({
			documentType: use.documentType,
			documentId: use.documentId,
			number: use.number,
			date: use.date,
			used: use.ref,
			wouldUse: next ? ruleRef(input.setCode, input.version, input.candidate, next) : null,
		});
	}
	documents.sort((a, b) => a.date.localeCompare(b.date) || a.documentId.localeCompare(b.documentId));
	return { setCode: input.setCode, version: input.version, documents, keptLocked: kept.size };
}
