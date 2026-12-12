import type {
	AccountsTemplate,
	BusinessKind,
	InstallActor,
	LawUpdateMode,
	TemplateAttentionRow,
	TemplateInstall,
	TemplateWaiting,
	WaitCause,
} from '@saha-textile/contracts';

import { latestVersion, published, unlockedFor } from './rules';

/**
 * How rule sets and templates install (owner-approved 12 Dec 2026, builder RI). Owner: "it has to be verbose, versatile
 * for an ERP of this scale and beyond with automations and automatics and manuals wherever applicable".
 *
 * - A law rule set (a tax rule set) the company's kind opens and never installed is installed by the release itself.
 * - A newer version of an installed law rule set is installed by the release when it changes no recorded document; one
 *   that would change documents of still-open periods waits for a person, with what it would change.
 * - Charts and report layouts are never installed by themselves: a newer version is offered to a person.
 * - A rule set read before any release step ran is still recorded on its first use, as the system's, never silently.
 */

/** RI: who installed a version, for an install saved before who installed it was kept too. */
export function installActorOf(install: Pick<TemplateInstall, 'actor' | 'installedBy'>): InstallActor {
	if (install.actor) return install.actor;
	return install.installedBy ? { by: 'person', userId: install.installedBy } : { by: 'system', reason: 'unrecorded' };
}

/** RI: the person's id an install names, for the stored `installedBy`. */
export function installedByOf(actor: InstallActor): string | null {
	return actor.by === 'person' ? actor.userId : null;
}

/** What a release does with a newer law version: install it, or leave it waiting for a person, and why. */
export type LawUpdateDecision =
	{ install: true; reason: 'no_documents' | 'no_figures_change' } | { install: false; cause: WaitCause };

export interface LawUpdateFacts {
	/** The company's setting: law updates that change no recorded document install by themselves, or always wait. */
	mode: LawUpdateMode;
	/** Documents of still-open periods whose figures the version would change (`ruleImpact`). */
	documents: number;
	/** Every area that reads the rule set reports the documents that read it (`RuleUseRegistry.covers`). */
	covered: boolean;
	/** The law days the version changes against the installed one (`changedSpan`); null when no figure changes. */
	span: { from: string; to: string | null } | null;
	/** The release's day (India). */
	today: string;
}

/**
 * RI: a newer version of an installed law rule set. `always_ask` waits whatever it changes. A version that would change
 * documents of open periods waits. One that changes no figure installs. One that changes days already past in a rule
 * set whose readers keep no rule references can't list what it may change, so it waits (`unlisted`) rather than claim
 * it changes nothing; one that changes only days still to come installs.
 */
export function lawUpdateDecision(facts: LawUpdateFacts): LawUpdateDecision {
	if (facts.mode === 'always_ask') return { install: false, cause: 'always_ask' };
	if (facts.documents > 0) return { install: false, cause: 'documents' };
	if (facts.span === null) return { install: true, reason: 'no_figures_change' };
	if (!facts.covered && facts.span.from <= facts.today) return { install: false, cause: 'unlisted' };
	return { install: true, reason: 'no_documents' };
}

/** RI: the law rule sets a release looks at for the company's kind. */
export interface ReleaseWork {
	/** Rule sets the kind opens with no installed version: installed by the release in either mode. */
	newRuleSets: { code: string; version: number }[];
	/** Installed rule sets with a newer published version, to weigh. */
	updates: { code: string; installed: number; version: number }[];
	/** Waiting marks with nothing newer behind them any more, to take off (the version each was for). */
	staleWaits: { code: string; version: number }[];
	/** A person's "Not now", raised again by the release (the version each was for). */
	notNow: { code: string; version: number }[];
}

const isLaw = (template: Pick<AccountsTemplate, 'kind'>) => template.kind === 'taxRules';

/** RI: what a release has to do: new law rule sets, newer law versions to weigh, marks to take off or raise again. */
export function releaseWork(
	templates: readonly AccountsTemplate[],
	installs: readonly TemplateInstall[],
	kind: BusinessKind,
): ReleaseWork {
	const installed = new Map(installs.map((install) => [install.code, install]));
	const work: ReleaseWork = { newRuleSets: [], updates: [], staleWaits: [], notNow: [] };
	const weighed = new Set<string>();
	for (const template of published(unlockedFor(templates, kind)).filter(isLaw)) {
		const newest = latestVersion(template).version;
		const install = installed.get(template.code);
		if (!install) work.newRuleSets.push({ code: template.code, version: newest });
		else if (install.version < newest) {
			work.updates.push({ code: template.code, installed: install.version, version: newest });
			weighed.add(template.code);
		}
	}
	for (const install of installs) {
		if (install.waiting && !weighed.has(install.code))
			work.staleWaits.push({ code: install.code, version: install.waiting.version });
		if (install.notNow) work.notNow.push({ code: install.code, version: install.notNow.version });
	}
	return work;
}

/** RI: whether a release's new waiting mark says the same as the one stored (its version, figures and cause). */
export function sameWait(stored: TemplateWaiting | null, next: TemplateWaiting): boolean {
	return (
		!!stored &&
		stored.version === next.version &&
		stored.documents === next.documents &&
		stored.keptLocked === next.keptLocked &&
		stored.cause === next.cause
	);
}

/**
 * RI: what the templates need from a person, for the worklist, the bell and the Go Live check. For each published
 * template the company's kind opens: a law update a release left waiting; a newer version to install by hand (a chart,
 * a report, or a rule set no release has weighed yet); or one never installed (a tax rule set, or a chart once the books
 * are set up; report layouts are recorded by the statements on their first use). A waiting mark or a "Not now" counts
 * only for the newest version.
 */
export function templateAttention(
	templates: readonly AccountsTemplate[],
	installs: readonly TemplateInstall[],
	kind: BusinessKind,
	booksSetUp: boolean,
): TemplateAttentionRow[] {
	const installed = new Map(installs.map((install) => [install.code, install]));
	const rows: TemplateAttentionRow[] = [];
	for (const template of published(unlockedFor(templates, kind))) {
		const newest = latestVersion(template);
		const install = installed.get(template.code) ?? null;
		const waiting = install?.waiting?.version === newest.version ? install.waiting : null;
		const notNow = install?.notNow?.version === newest.version ? install.notNow : null;
		let state: TemplateAttentionRow['state'] | null = null;
		if (!install) state = isLaw(template) || (template.kind === 'chart' && booksSetUp) ? 'missing' : null;
		else if (install.version < newest.version) state = waiting ? 'waiting' : 'available';
		if (state)
			rows.push({
				code: template.code,
				name: template.name,
				kind: template.kind,
				state,
				installedVersion: install?.version ?? null,
				version: newest.version,
				validFrom: newest.validFrom,
				publishedAt: newest.publishedAt,
				waiting,
				notNow,
			});
	}
	return rows.sort((a, b) => a.code.localeCompare(b.code));
}
