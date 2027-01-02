import type {
	AccountsTemplate,
	BusinessKind,
	ChartTemplateContent,
	ChartTemplateGroup,
	ChartTemplateLedger,
	TaxRuleEntry,
	TaxRuleSetContent,
	TemplateChanges,
	TemplateVersion,
} from '@saha-textile/contracts';

import { ROLE_REGISTRY, missingRoles, rolesOf } from '../ledger/roles';
import { istDay } from '../purchasing/fiscal-year';
import { reportProblems } from './report-rules';
import { expenseRolesOf } from './reverse-charge-rules';
import { kindEffects } from '../company/company-rules';
import { entriesInForce, overlappingKeys, sameThing } from './rule-lookup';
import { dayBefore } from '../days/days';

/** AT1, AT2: a template is open for a kind of company when it is shared or lists that kind; otherwise locked, with why. */
export function lockState(
	template: Pick<AccountsTemplate, 'appliesTo'>,
	kind: BusinessKind,
): { locked: boolean; lockReason: 'not_this_kind' | null } {
	const open = template.appliesTo.all || template.appliesTo.kinds.includes(kind);
	return open ? { locked: false, lockReason: null } : { locked: true, lockReason: 'not_this_kind' };
}

/** The newest version of a template. */
export function latestVersion(template: Pick<AccountsTemplate, 'versions'>): TemplateVersion {
	return template.versions.reduce((best, v) => (v.version > best.version ? v : best));
}

/**
 * The chart or report version whose dates cover a day. Tax rule sets never use it (F-01): the installed version's
 * entries apply by their own law dates.
 */
export function versionOn(template: Pick<AccountsTemplate, 'versions'>, day: string): TemplateVersion | null {
	const inForce = template.versions.filter((v) => v.validFrom <= day && (v.validTo === null || v.validTo >= day));
	return inForce.length ? inForce.reduce((best, v) => (v.version > best.version ? v : best)) : null;
}

/** Templates with at least one version: one only drafted in the builder is used by nothing yet. */
export function published<T extends Pick<AccountsTemplate, 'versions'>>(templates: readonly T[]): T[] {
	return templates.filter((t) => t.versions.length > 0);
}

/** The templates a kind of company opens, in library order (shared first). */
export function unlockedFor<T extends Pick<AccountsTemplate, 'appliesTo'>>(
	templates: readonly T[],
	kind: BusinessKind,
): T[] {
	return [...templates]
		.filter((t) => !lockState(t, kind).locked)
		.sort((a, b) => Number(b.appliesTo.all) - Number(a.appliesTo.all));
}

/**
 * The chart a company's books start from: its shared and exclusive chart templates together. Refused with
 * `template_duplicate_key:<key>` when two templates define the same group or ledger, and with
 * `template_unknown_parent:<key>` / `template_unknown_group:<key>` when one points at a group none of them has.
 */
export function mergeCharts(contents: readonly ChartTemplateContent[]): {
	groups: ChartTemplateGroup[];
	ledgers: ChartTemplateLedger[];
} {
	const groups = contents.flatMap((c) => c.groups);
	const ledgers = contents.flatMap((c) => c.ledgers);
	const seen = new Set<string>();
	for (const key of [...groups.map((g) => `g:${g.key}`), ...ledgers.map((l) => `l:${l.key}`)]) {
		if (seen.has(key)) throw new Error(`template_duplicate_key:${key.slice(2)}`);
		seen.add(key);
	}
	const groupKeys = new Set(groups.map((g) => g.key));
	const orphan = groups.find((g) => g.parentKey !== null && !groupKeys.has(g.parentKey));
	if (orphan) throw new Error(`template_unknown_parent:${orphan.key}`);
	const lost = ledgers.find((l) => !groupKeys.has(l.groupKey));
	if (lost) throw new Error(`template_unknown_group:${lost.key}`);
	return { groups, ledgers };
}

/**
 * What the shipped starter templates add to a library: the templates it lacks, and newer starter versions of templates
 * no person has published a version of. A person's own versions are never mixed with shipped ones; a newer version is
 * only offered as an update and installed by a person (AT-D5).
 */
export function starterChanges(
	stored: readonly AccountsTemplate[],
	starters: readonly AccountsTemplate[],
): { inserts: AccountsTemplate[]; updates: { template: AccountsTemplate; expectedUpdatedAt: string }[] } {
	const byCode = new Map(stored.map((template) => [template.code, template]));
	const inserts = starters.filter((starter) => !byCode.has(starter.code));
	const updates = starters.flatMap((starter) => {
		const mine = byCode.get(starter.code);
		if (!mine || mine.versions.some((v) => v.publishedBy !== null)) return [];
		const newest = latestVersion(mine).version;
		const newer = starter.versions.filter((v) => v.version > newest);
		if (!newer.length) return [];
		return [
			{
				template: { ...mine, versions: [...mine.versions, ...newer], updatedAt: starter.updatedAt },
				expectedUpdatedAt: mine.updatedAt,
			},
		];
	});
	return { inserts, updates };
}

/** The entries of a tax rule set that apply to a kind of company on a day (each entry has its own kinds and dates). */
export function entriesOn(entries: readonly TaxRuleEntry[], kind: BusinessKind, day: string): TaxRuleEntry[] {
	return entries.filter(
		(entry) =>
			(entry.kinds === null || entry.kinds.includes(kind)) &&
			entry.from <= day &&
			(entry.to === null || entry.to >= day),
	);
}

/** AT1 "What opens": for a kind of company, the templates it unlocks by type, with the newest version of each. */
export interface WhatOpens {
	charts: { code: string; name: string; version: number }[];
	taxRules: { code: string; name: string; version: number; entries: number }[];
	reports: { code: string; name: string; version: number }[];
	/** Templates of other kinds that stay locked (listed greyed in Accounts templates). */
	locked: number;
}

export function whatOpens(templates: readonly AccountsTemplate[], kind: BusinessKind, day: string): WhatOpens {
	const opens: WhatOpens = { charts: [], taxRules: [], reports: [], locked: 0 };
	for (const template of published(templates)) {
		if (lockState(template, kind).locked) {
			opens.locked += 1;
			continue;
		}
		const latest = latestVersion(template);
		const row = { code: template.code, name: template.name, version: latest.version };
		// A rule set counts the entries in force for the kind and its TDS deductor class (MC-01).
		const scope = { kind, deductor: kindEffects(kind).tdsDeductorClass };
		if (latest.content.kind === 'taxRules')
			opens.taxRules.push({ ...row, entries: entriesInForce(latest.content.entries, day, scope).length });
		else if (latest.content.kind === 'chart') opens.charts.push(row);
		else opens.reports.push(row);
	}
	return opens;
}

const KINDS: readonly BusinessKind[] = [
	'proprietorship',
	'partnership',
	'llp',
	'private_limited_opc',
	'private_limited',
];
const DOCUMENT_TYPES = [...new Set(ROLE_REGISTRY.flatMap((role) => role.neededBy))];

/** A chart template's groups and ledgers as role holders (a key plays its own role unless roles are listed). */
const holders = (items: readonly { key: string; roles: readonly string[] }[]) =>
	items.map((item) => ({ id: item.key, systemKey: item.key, roles: item.roles }));

/** The kinds of company a template is for. */
export const kindsOf = (template: Pick<AccountsTemplate, 'appliesTo'>): readonly BusinessKind[] =>
	template.appliesTo.all ? KINDS : template.appliesTo.kinds;

/**
 * The chart a kind of company opens: every published chart template it unlocks except `code`, with `extra` added, as
 * role holders. Refused like `mergeCharts` when the charts don't fit together.
 */
export function chartFor(
	kind: BusinessKind,
	library: readonly AccountsTemplate[],
	code: string,
	extra: readonly ChartTemplateContent[],
) {
	const others = published(unlockedFor(library, kind))
		.filter((t) => t.code !== code)
		.map((t) => latestVersion(t).content)
		.filter((c): c is ChartTemplateContent => c.kind === 'chart');
	const merged = mergeCharts([...others, ...extra]);
	return { groups: holders(merged.groups), ledgers: holders(merged.ledgers) };
}

/** The keys of every limits rule set's newest version in a library (what a TDS deductor test may name). */
function limitKeys(library: readonly AccountsTemplate[]): Set<string> {
	return new Set(
		published(library).flatMap((template) => {
			const content = latestVersion(template).content;
			return content.kind === 'taxRules' && content.list === 'limits' ? content.entries.map((e) => e.key) : [];
		}),
	);
}

/** An entry's values that belong to one list only, against the set's list (each code names the value out of place, and the entry). */
function listProblems(entry: TaxRuleEntry, list: TaxRuleSetContent['list'], limits: () => Set<string>): string[] {
	const problems: string[] = [];
	// A due-date rule needs its return, day and months (RS-DUE); a law value may count from a year's end with one.
	if (list === 'dueDates' ? !entry.due : !!entry.due && list !== 'lawValues')
		problems.push(`template_entry_due:${entry.key}`);
	// TDS terms sit only on TDS entries (an older TDS entry without them deducts for every class, always).
	if (entry.tds && list !== 'tds') problems.push(`template_entry_tds:${entry.key}`);
	// A former name is printed on the papers the entry names, for as long as it says.
	const former = entry.field?.line === 'formerName' ? entry.field : null;
	if (list === 'documentFields' ? !entry.field : !!entry.field) problems.push(`template_entry_field:${entry.key}`);
	else if (former && !(former.papers && entry.count)) problems.push(`template_entry_field:${entry.key}`);
	if (list === 'hsnRates' ? !/^\d{2,8}$/.test(entry.code) : !!entry.hsnRate)
		problems.push(`template_entry_hsn:${entry.key}`);
	// A price band that ends where it starts, or below, holds for no price at all (RS-HSN-RATES).
	const { aboveINR = null, upToINR = null } = entry.hsnRate ?? {};
	if (aboveINR !== null && upToINR !== null && aboveINR >= upToINR) problems.push(`template_entry_band:${entry.key}`);
	const counted = entry.count && !former;
	if ((entry.days || entry.window || counted || entry.month || entry.tableRow) && list !== 'lawValues')
		problems.push(`template_entry_value:${entry.key}`);
	const test = entry.tds?.test;
	if (test?.test === 'prev_year_turnover_above' && test.limits.some((key) => !limits().has(key)))
		problems.push(`template_entry_test:${entry.key}`);
	return problems;
}

/**
 * AT5's publishing checks for a tax rule set: entries for the same thing never overlap in their law dates (F-01), no
 * entry ends before it starts, an entry names only kinds the set applies to, every expense role an entry posts to has a
 * ledger in the chart of each kind it applies to, TDS sections and limits have their amount, a limit has no rate, each
 * list's own values sit only in it, a price band ends above where it starts, and a TDS deductor test names limits and
 * sections that exist.
 */
export function ruleSetProblems(
	template: Pick<AccountsTemplate, 'code' | 'appliesTo'>,
	content: TaxRuleSetContent,
	library: readonly AccountsTemplate[],
): string[] {
	const problems = new Set<string>();
	for (const key of overlappingKeys(content.entries)) problems.add(`template_entry_overlap:${key}`);
	let known: Set<string> | null = null;
	const limits = () => (known ??= limitKeys(library));
	const keys = new Set(content.entries.map((entry) => entry.key));
	for (const entry of content.entries) {
		if (entry.to !== null && entry.to < entry.from) problems.add(`template_entry_dates:${entry.key}`);
		if (!template.appliesTo.all && entry.kinds?.some((kind) => !template.appliesTo.kinds.includes(kind)))
			problems.add(`template_entry_kind:${entry.key}`);
		// TDS sections and limits need their amount (AT5b, AT5c); a limit has no rate.
		if ((content.list === 'tds' || content.list === 'limits') && entry.limitINR === null)
			problems.add(`template_entry_limit:${entry.key}`);
		if (content.list === 'limits' && entry.ratePercent !== 0) problems.add(`template_entry_rate:${entry.key}`);
		for (const problem of listProblems(entry, content.list, limits)) problems.add(problem);
		const test = entry.tds?.test;
		if (test?.test === 'not_liable_under' && test.keys.some((key) => !keys.has(key) || key === entry.key))
			problems.add(`template_entry_test:${entry.key}`);
	}
	for (const kind of kindsOf(template)) {
		const roles = new Set(
			content.entries.flatMap((entry) =>
				entry.kinds === null || entry.kinds.includes(kind) ? expenseRolesOf(entry) : [],
			),
		);
		if (!roles.size) continue;
		let chart: ReturnType<typeof chartFor>;
		try {
			chart = chartFor(kind, library, template.code, []);
		} catch (error) {
			problems.add((error as Error).message);
			continue;
		}
		const played = new Set(chart.ledgers.flatMap((ledger) => rolesOf(ledger)));
		for (const role of roles) if (!played.has(role)) problems.add(`template_role_missing:${role}:${kind}`);
	}
	return [...problems];
}

/**
 * AT3's publishing checks: the draft is of the template's type and starts after the newest version; for a chart, with
 * every other chart template each kind it applies to opens, the merged chart is whole, every role a document needs has a
 * ledger (or group), and no role is played twice; a tax rule set passes AT5's checks (`ruleSetProblems`). Codes the
 * admin puts in words.
 */
export function publishProblems(template: AccountsTemplate, library: readonly AccountsTemplate[]): string[] {
	const draft = template.draft;
	if (!draft) return ['template_no_draft'];
	const problems = new Set<string>();
	if (draft.content.kind !== template.kind) problems.add('template_wrong_kind');
	// A tax rule set's version is dated the day it is published (F-01); a chart's or report's starts after the last.
	if (
		draft.content.kind !== 'taxRules' &&
		template.versions.length &&
		draft.validFrom <= latestVersion(template).validFrom
	)
		problems.add('template_dates_overlap');
	if (draft.content.kind === 'taxRules') {
		// A rule set's list is fixed once it is published (AT5-D1).
		const latest = template.versions.length ? latestVersion(template).content : null;
		if (latest?.kind === 'taxRules' && latest.list !== draft.content.list) problems.add('template_list_changed');
		return [...problems, ...ruleSetProblems(template, draft.content, library)];
	}
	if (draft.content.kind === 'report') return [...problems, ...reportProblems(template, draft.content, library)];
	const content = draft.content;
	for (const kind of kindsOf(template)) {
		let chart: ReturnType<typeof chartFor>;
		try {
			chart = chartFor(kind, library, template.code, [content]);
		} catch (error) {
			problems.add((error as Error).message);
			continue;
		}
		for (const type of DOCUMENT_TYPES)
			for (const role of missingRoles(chart, type)) problems.add(`template_role_missing:${role}:${kind}`);
		const played = new Map<string, number>();
		for (const role of chart.ledgers.flatMap((ledger) => rolesOf(ledger)))
			played.set(role, (played.get(role) ?? 0) + 1);
		for (const [role, count] of played) if (count > 1) problems.add(`template_role_ambiguous:${role}`);
	}
	return [...problems];
}

/** AT3 "Changes from vN": what the draft adds, removes and renames against the newest version, by key. */
export function chartChanges(before: ChartTemplateContent | null, after: ChartTemplateContent): TemplateChanges {
	const items = (c: ChartTemplateContent | null) =>
		new Map([...(c?.groups ?? []), ...(c?.ledgers ?? [])].map((item) => [item.key, item.name]));
	const old = items(before);
	const now = items(after);
	return {
		added: [...now].filter(([key]) => !old.has(key)).map(([, name]) => name),
		removed: [...old].filter(([key]) => !now.has(key)).map(([, name]) => name),
		renamed: [...now].filter(([key, name]) => old.has(key) && old.get(key) !== name).map(([, name]) => name),
		changed: [],
	};
}

/**
 * AT5 "Compare with vN": the rule set entries the draft adds, removes and renames against the newest version, and those
 * whose code, rate, expense role, kinds, dates, source, CA review state or other values changed. Entries are matched as
 * the same thing (F-01: key, code and scope); of several dated entries of one thing, those with the same first day pair
 * up, and one left on each side pairs too.
 */
export function ruleSetChanges(before: TaxRuleSetContent | null, after: TaxRuleSetContent): TemplateChanges {
	const facts = (entry: TaxRuleEntry) =>
		JSON.stringify([
			entry.code,
			entry.ratePercent,
			entry.expenseRole,
			entry.alsoRoles ?? null,
			entry.kinds,
			entry.from,
			entry.to,
			entry.source,
			entry.caReview,
			entry.limitINR,
			entry.limitPer,
			entry.due,
			entry.days ?? null,
			entry.window ?? null,
			entry.tds ?? null,
			entry.field ?? null,
			entry.hsnRate ?? null,
			entry.reverseCharge ?? null,
			entry.challan ?? null,
		]);
	const left = [...(before?.entries ?? [])];
	const pairs: [TaxRuleEntry, TaxRuleEntry][] = [];
	const added: TaxRuleEntry[] = [];
	const take = (now: TaxRuleEntry, match: (was: TaxRuleEntry) => boolean) => {
		const at = left.findIndex((was) => sameThing(was, now) && match(was));
		if (at < 0) return false;
		pairs.push([left.splice(at, 1)[0] as TaxRuleEntry, now]);
		return true;
	};
	const unmatched = after.entries.filter((now) => !take(now, (was) => was.from === now.from));
	for (const now of unmatched) {
		const alone = (list: readonly TaxRuleEntry[]) => list.filter((other) => sameThing(other, now)).length === 1;
		if (!(alone(left) && alone(unmatched) && take(now, () => true))) added.push(now);
	}
	return {
		added: added.map((entry) => entry.name),
		removed: left.map((entry) => entry.name),
		renamed: pairs.filter(([was, now]) => was.name !== now.name).map(([, now]) => now.name),
		changed: pairs.filter(([was, now]) => facts(was) !== facts(now)).map(([, now]) => now.name),
	};
}

/**
 * AT3 Publish: the draft becomes the next version (pending CA review) and the draft is cleared. A tax rule set's version
 * is dated the day it is published and closes no earlier version: its entries carry their own law dates (F-01).
 */
export function publishDraft(template: AccountsTemplate, by: string | null, now: string): AccountsTemplate {
	const draft = template.draft;
	if (!draft) return template;
	const ruleSet = draft.content.kind === 'taxRules';
	const validFrom = ruleSet ? istDay(now) : draft.validFrom;
	const next: TemplateVersion = {
		version: template.versions.length ? latestVersion(template).version + 1 : 1,
		validFrom,
		validTo: null,
		source: draft.source,
		caReview: 'pending',
		notes: draft.notes,
		content: draft.content,
		publishedAt: now,
		publishedBy: by,
	};
	const versions = ruleSet
		? template.versions
		: template.versions.map((v) =>
				v.validTo === null && v.validFrom < validFrom ? { ...v, validTo: dayBefore(validFrom) } : v,
			);
	return { ...template, versions: [...versions, next], draft: null, updatedAt: now };
}
