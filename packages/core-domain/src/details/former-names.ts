import type { BusinessKind, CompanyNames, DocumentKind, TaxRuleEntry } from '@saha-textile/contracts';

import { addMonths } from '../days/days';
import { entriesInForce } from '../templates/rule-lookup';

import { type DetailMoment, rowsBy } from './dated-details';

/**
 * For how many months after a change of its name a company of this kind prints the former one on a paper of this kind
 * (RS-DOC-FIELDS, `formerName`; Companies Act 2013 s.12(3)); null where no entry says so on that day. An entry names its
 * papers: whether tax invoices are among them is the CA's to say, and then an entry of its own.
 */
export function formerNameMonths(
	entries: readonly TaxRuleEntry[],
	{ doc, day, kind }: { doc: DocumentKind; day: string; kind: BusinessKind },
): number | null {
	for (const { field, count } of entriesInForce(entries, day, { kind }))
		if (field?.line === 'formerName' && field.papers?.includes(doc) && count)
			return count.unit === 'years' ? count.value * 12 : count.value;
	return null;
}

/**
 * The legal names a company had before, the newest first, of the changes less than `months` old on a day, as they were
 * known at a moment. A corrected typing mistake is no change of name: the wrong spelling never was one.
 */
export function formerNamesOn(rows: readonly CompanyNames[], when: DetailMoment, months: number): string[] {
	// One name for each day names held from, as corrected last.
	const held = new Map<string, CompanyNames>();
	for (const row of rowsBy(rows, when)) {
		const other = held.get(row.from ?? '');
		if (!other || row.recordedAt >= other.recordedAt) held.set(row.from ?? '', row);
	}
	const names = [...held].sort(([a], [b]) => (a < b ? -1 : 1)).map(([from, { legalName }]) => ({ from, legalName }));
	const word = (name: string) => name.trim().toLowerCase();
	const said = new Set([word(names.at(-1)?.legalName ?? '')]);
	const former: string[] = [];
	// Back from the present name: what stood before each change that is young enough.
	for (let at = names.length - 1; at > 0; at -= 1) {
		const { from } = names[at] as (typeof names)[number];
		const { legalName } = names[at - 1] as (typeof names)[number];
		if (addMonths(from, months) <= when.day || said.has(word(legalName))) continue;
		said.add(word(legalName));
		former.push(legalName);
	}
	return former;
}
