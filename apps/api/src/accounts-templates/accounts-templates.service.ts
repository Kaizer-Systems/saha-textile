import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import type {
	AccountsTemplate,
	BusinessKind,
	ChartTemplateContent,
	InstallActor,
	InstallActorView,
	RcmChoice,
	RuleEntryRef,
	RuleImpact,
	RuleImpactAnswer,
	RuleTestDate,
	TemplatePublished,
	TemplateChanges,
	TemplateContent,
	TemplateDraftWrite,
	TemplateKind,
	TemplateNew,
	TemplatePublish,
	TemplatesOpen,
	TaxRuleEntry,
	ReportTemplateContent,
	TaxRuleSetContent,
	TemplateInstall,
	TemplateLibraryRow,
	TemplateVersion,
} from '@saha-textile/contracts';
import {
	type AccountsTemplateRepository,
	type AdminUserRepository,
	type AuditLogRepository,
	type CompanyRepository,
	type PeriodLockRepository,
	type RuleScope,
	type TdsSection,
	changedSpan,
	entriesInForce,
	entryInForce,
	entryOfRef,
	entryTestedOn,
	installActorOf,
	installedByOf,
	kindEffects,
	precedingFinancialYear,
	rcmChoiceOf,
	ruleImpact,
	ruleRef,
	tdsSectionsFor,
	turnoverOf,
	latestVersion,
	lockState,
	mergeCharts,
	starterChanges,
	starterTemplates,
	type TemplateInstallRepository,
	type TransactionContext,
	type TransactionManagerPort,
	unlockedFor,
	entriesOn,
	financialYearOfDay,
	istDay,
	PARTNER_PAY_SET,
	partnerPayOn,
	whatOpens,
	chartChanges,
	ruleSetChanges,
	publishDraft,
	publishProblems,
	published,
} from '@saha-textile/core-domain';

import { yearStartMonthOf } from '../common/company-year';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	ACCOUNTS_TEMPLATE_REPOSITORY,
	ADMIN_USER_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	COMPANY_REPOSITORY,
	PERIOD_LOCK_REPOSITORY,
	TEMPLATE_INSTALL_REPOSITORY,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { codedRefusal } from '../common/coded-refusal';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { RuleUseRegistry } from './rule-use-registry';

/** What a new template of each type starts as, when it doesn't start from another. */
const EMPTY: Record<TemplateKind, TemplateContent> = {
	chart: { kind: 'chart', groups: [], ledgers: [] },
	taxRules: { kind: 'taxRules', list: 'reverseCharge', entries: [] },
	report: { kind: 'report', columns: 'thisAndLast', notes: false, level: null, lines: [] },
};

/** A template and the version of it the books take. */
export interface TemplatePick {
	code: string;
	version: number;
}

type ChartVersion = TemplateVersion & { content: ChartTemplateContent };

/** A tax rule set as the company uses it: the installed version's number and entries. */
export interface InstalledRuleSet {
	code: string;
	version: number;
	entries: TaxRuleEntry[];
}

/**
 * RI: an install to record: the version, who installed it and, for the audit entry, what it changed. Every install is
 * written to Governance › Audit (`accounts.template.install`), whoever made it.
 */
export interface InstallRecord {
	code: string;
	version: number;
	actor: InstallActor;
	/** The reason a person gave (optional). */
	reason?: string;
	/** A rule set's documents of open periods the version changes, and those kept in filed or locked periods. */
	documents?: number;
	keptLocked?: number;
	/** The chart items added to the books, by name. */
	added?: readonly string[];
	/** The person whose action led to a system install (a statement read), named in the audit entry. */
	causedBy?: string | null;
}

/** RI: what a version of a rule set would change, and whether every reader of the set reports its documents. */
export interface RuleWeight {
	impact: RuleImpact;
	/** The law days it changes against the installed version; null when no figure changes. */
	span: { from: string; to: string | null } | null;
	covered: boolean;
}

/** RI: an install's mark (waiting, Not now) counts only while that newest version is still to install. */
function current<T extends { version: number }>(
	mark: T | null,
	newest: number | undefined,
	toInstall: boolean,
): T | null {
	return toInstall && mark?.version === newest ? mark : null;
}

/** RI: the audit entry's words for who installed a version. */
function actorMetadata(actor: InstallActor): Record<string, string> {
	if (actor.by === 'release') return { by: 'release', release: actor.release, decision: actor.reason };
	if (actor.by === 'system') return { by: 'system', decision: actor.reason };
	return { by: 'person', decision: 'person' };
}

/** An entry in force for a document, with the reference the document keeps (F-01). */
export interface RuleHit {
	entry: TaxRuleEntry;
	ref: RuleEntryRef;
}

/**
 * Accounts templates (owner-approved 2026-11-24, step T2): charts of accounts, tax rule sets and report layouts are data
 * with a reference code and dated versions, unlocked by the kind of company. The library starts from the starter
 * templates (AT-D1) and the company's books are installed from the shared templates plus its kind's own.
 */
@Injectable()
export class AccountsTemplatesService {
	private seeding: Promise<void> | null = null;

	constructor(
		@Inject(ACCOUNTS_TEMPLATE_REPOSITORY) private readonly templates: AccountsTemplateRepository,
		@Inject(TEMPLATE_INSTALL_REPOSITORY) private readonly installs: TemplateInstallRepository,
		@Inject(COMPANY_REPOSITORY) private readonly company: Pick<CompanyRepository, 'getProfile'>,
		/** F-01: months locked in the books keep their documents' figures when a newer rule version is weighed. */
		@Optional()
		@Inject(PERIOD_LOCK_REPOSITORY)
		private readonly periods: Pick<PeriodLockRepository, 'list'> | null = null,
		/** F-01: the areas that report the documents which read a rule set. */
		@Optional()
		@Inject(RuleUseRegistry)
		private readonly uses: Pick<RuleUseRegistry, 'usesOf' | 'covers'> | null = null,
		/** RI: every install is in Governance › Audit. */
		@Optional()
		@Inject(AUDIT_LOG_REPOSITORY)
		private readonly audit: Pick<AuditLogRepository, 'append'> | null = null,
		/** RI: the name of the person who installed a version, for the library. */
		@Optional()
		@Inject(ADMIN_USER_REPOSITORY)
		private readonly admins: Pick<AdminUserRepository, 'findById'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	/**
	 * The shipped starter templates reach the library once each: a template it lacks is added, and a newer starter
	 * version of a template no person has published is added as an update (installed only by a person, AT-D5).
	 */
	private ensureLibrary(): Promise<void> {
		this.seeding ??= (async () => {
			const { inserts, updates } = starterChanges(
				await this.templates.list(),
				starterTemplates(new Date().toISOString()),
			);
			// Another API instance may write the same first: theirs stands.
			const theirs = (code: string) => (error: unknown) => {
				if ((error as Error).message !== code) throw error;
			};
			for (const template of inserts)
				await this.templates.insert(template).catch(theirs('duplicate_template_code'));
			for (const update of updates)
				await this.templates.save(update.template, update.expectedUpdatedAt).catch(theirs('template_changed'));
		})().catch((error: unknown) => {
			this.seeding = null;
			throw error;
		});
		return this.seeding;
	}

	/** The kind of business on Settings › Company (proprietorship until it is set). */
	async kind(): Promise<BusinessKind> {
		return (await this.company.getProfile())?.kind ?? 'proprietorship';
	}

	/** Settings › Accounts templates (AT2): every template; another kind's stay listed, locked, with the reason (AT-D2). */
	async library(): Promise<TemplateLibraryRow[]> {
		await this.ensureLibrary();
		const [templates, installs, kind] = await Promise.all([
			this.templates.list(),
			this.installs.list(),
			this.kind(),
		]);
		const installed = new Map(installs.map((install) => [install.code, install]));
		const names = await this.personNames(installs);
		return templates.map(({ versions, draft, ...template }) => {
			// A template made in the builder has no version until it is published.
			const newest = versions.length ? latestVersion({ versions }) : null;
			const install = installed.get(template.code) ?? null;
			const installedVersion = install?.version ?? null;
			const actor = install ? installActorOf(install) : null;
			const updateAvailable = (newest?.version ?? 0) > (installedVersion ?? Number.POSITIVE_INFINITY);
			return {
				...template,
				latestVersion: newest?.version ?? null,
				validFrom: newest?.validFrom ?? null,
				caReview: newest?.caReview ?? null,
				hasDraft: draft !== null,
				...lockState(template, kind),
				installedVersion,
				updateAvailable,
				installedAt: install?.installedAt ?? null,
				installedBy: actor && this.actorView(actor, names),
				installReason: install?.reason ?? '',
				waiting: current(install?.waiting ?? null, newest?.version, updateAvailable),
				notNow: current(install?.notNow ?? null, newest?.version, updateAvailable),
			};
		});
	}

	/** RI: the names of the people who installed versions, by id (a login's display name, else its email or username). */
	private async personNames(installs: readonly TemplateInstall[]): Promise<Map<string, string | null>> {
		const ids = new Set(
			installs.map((install) => installedByOf(installActorOf(install))).filter((id): id is string => id !== null),
		);
		const names = new Map<string, string | null>();
		for (const id of ids) {
			const user = await this.admins?.findById(id).catch(() => null);
			names.set(id, user?.displayName || user?.email || user?.username || null);
		}
		return names;
	}

	/** RI: who installed a version as the library shows it. */
	private actorView(actor: InstallActor, names: ReadonlyMap<string, string | null>): InstallActorView {
		return actor.by === 'person' ? { ...actor, name: names.get(actor.userId) ?? null } : actor;
	}

	/** RI: every template in the library with its versions (the starter templates reach it first). */
	async all(): Promise<AccountsTemplate[]> {
		await this.ensureLibrary();
		return this.templates.list();
	}

	/**
	 * Whether the company's books are set up: a chart template recorded as installed (AT1 "Save and set up the books",
	 * or books kept from before templates). A rule set recorded on its first use doesn't count.
	 */
	async booksSetUp(context?: TransactionContext): Promise<boolean> {
		const installs = await this.installs.list(context);
		if (!installs.length) return false;
		const charts = new Set(
			(await this.templates.list())
				.filter((template) => template.kind === 'chart')
				.map((template) => template.code),
		);
		return installs.some((install) => charts.has(install.code));
	}

	/** AT1 "What opens" for a kind of company, and whether the books are already set up. */
	async opens(kind: BusinessKind, now = new Date()): Promise<TemplatesOpen> {
		await this.ensureLibrary();
		const [templates, booksSetUp, profile] = await Promise.all([
			this.templates.list(),
			this.booksSetUp(),
			this.company.getProfile(),
		]);
		// The kind may be one only picked on the form, so its rule set is read from the library, not as installed.
		const partners = published(unlockedFor(templates, kind)).find((t) => t.code === PARTNER_PAY_SET);
		const rules = partners ? latestVersion(partners).content : null;
		const year = financialYearOfDay(istDay(now), yearStartMonthOf(profile));
		return {
			...whatOpens(templates, kind, istDay(now)),
			booksSetUp,
			partnerPay: rules?.kind === 'taxRules' ? partnerPayOn(rules.entries, year.to, kind) : null,
		};
	}

	/**
	 * T3: every template the kind unlocks is recorded as installed at its newest version, by the person who set up the
	 * books; installed ones keep theirs. RI: each is logged. With the set-up's own `context` they are saved together, for
	 * the kind it names: the company may be saved in the same step.
	 */
	async installUnlocked(
		by: string | null,
		now = new Date(),
		context?: TransactionContext,
		ofKind?: BusinessKind,
	): Promise<void> {
		await this.ensureLibrary();
		// One after the other: a step's session takes one operation at a time.
		const templates = await this.templates.list();
		const installs = await this.installs.list(context);
		const kind = ofKind ?? (await this.kind());
		const have = new Set(installs.map((install) => install.code));
		const actor: InstallActor = by ? { by: 'person', userId: by } : { by: 'system', reason: 'set_up' };
		for (const template of published(unlockedFor(templates, kind)).filter((t) => !have.has(t.code)))
			await this.recordInstall(
				{ code: template.code, version: latestVersion(template).version, actor },
				now,
				context,
			);
	}

	/**
	 * Audit V-13: the statement layouts the kind unlocks, recorded as installed when none is yet. A layout added to the
	 * library after the books were set up (P&L and balance sheet, 24 Nov 2026) was otherwise never recorded, so the
	 * statements could not be printed. Layouts only: they change nothing in the books, unlike a chart. RI: recorded as
	 * the system's on first use, logged with the person whose statement asked for it.
	 */
	async installUnlockedReports(by: string | null, now = new Date()): Promise<void> {
		await this.ensureLibrary();
		const [templates, installs, kind] = await Promise.all([
			this.templates.list(),
			this.installs.list(),
			this.kind(),
		]);
		const have = new Set(installs.map((install) => install.code));
		for (const template of published(unlockedFor(templates, kind)).filter(
			(t) => t.kind === 'report' && !have.has(t.code),
		))
			await this.recordInstall(
				{
					code: template.code,
					version: latestVersion(template).version,
					actor: { by: 'system', reason: 'first_use' },
					causedBy: by,
				},
				now,
			);
	}

	/**
	 * RI: the company now uses this version of the template (what it adds to the books is done before): the install is
	 * saved with who made it and any waiting mark or "Not now" taken off, and logged in Governance › Audit with the
	 * version before and after, why, and what it changed: one step, or the caller's own.
	 */
	recordInstall(record: InstallRecord, now = new Date(), context?: TransactionContext): Promise<void> {
		const at = now.toISOString();
		return context
			? this.keepInstall(record, at, context)
			: this.transactions.withTransaction((step) => this.keepInstall(record, at, step));
	}

	private async keepInstall(record: InstallRecord, at: string, context: TransactionContext): Promise<void> {
		const before = (await this.installs.list(context)).find((row) => row.code === record.code);
		const installedBy = installedByOf(record.actor);
		await this.installs.save(
			{
				code: record.code,
				version: record.version,
				installedAt: at,
				installedBy,
				actor: record.actor,
				reason: record.reason ?? '',
				waiting: null,
				notNow: null,
			},
			context,
		);
		await this.audit?.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: installedBy ?? record.causedBy ?? null,
				targetUserId: null,
				audience: record.actor.by === 'person' ? 'admin' : 'system',
				action: 'accounts.template.install',
				entityType: 'accounts_template',
				entityId: record.code,
				severity: 'info',
				retentionTier: 'books',
				diffs: [
					{ field: 'version', before: before ? String(before.version) : null, after: String(record.version) },
				],
				metadata: {
					...actorMetadata(record.actor),
					note: record.reason ?? '',
					documents: record.documents ?? 0,
					keptLocked: record.keptLocked ?? 0,
					added: (record.added ?? []).join(', '),
				},
				requestId: null,
				ipHash: null,
				userAgentHash: null,
				createdAt: at,
			},
			context,
		);
	}

	/** One template with every version, by its reference code. */
	async get(code: string): Promise<AccountsTemplate> {
		await this.ensureLibrary();
		const template = await this.templates.findByCode(code);
		if (!template) throw new NotFoundException(accountsRefusal('template_not_found'));
		return template;
	}

	/**
	 * The chart a company's books start from: the shared chart templates and its own kind's, newest versions (AT1). The
	 * kind is the saved one, or the one named: a company that is saved together with its books.
	 */
	async startingChart(
		ofKind?: BusinessKind,
	): Promise<{ chart: ReturnType<typeof mergeCharts>; picks: TemplatePick[] }> {
		await this.ensureLibrary();
		const kind = ofKind ?? (await this.kind());
		const charts = published(unlockedFor(await this.templates.list(), kind))
			.map((template) => ({ code: template.code, version: latestVersion(template) }))
			.filter((pick): pick is { code: string; version: ChartVersion } => pick.version.content.kind === 'chart');
		return {
			chart: mergeCharts(charts.map((pick) => pick.version.content)),
			picks: charts.map((pick) => ({ code: pick.code, version: pick.version.version })),
		};
	}

	/**
	 * Records what the books were installed from, once. Books seeded before templates existed are recorded as installed
	 * from the templates that hold the same chart, so nothing is seeded again. All of them in one step: with only some
	 * recorded, the next look would take the rest as done.
	 */
	async recordInstalls(picks: readonly TemplatePick[], now = new Date()): Promise<void> {
		await this.transactions.withTransaction(async (context) => {
			if ((await this.installs.list(context)).length) return;
			const actor: InstallActor = { by: 'system', reason: 'books_before_templates' };
			for (const pick of picks) await this.recordInstall({ ...pick, actor }, now, context);
		});
	}

	/**
	 * The version of a template the company uses: the one installed, or, on first use, the newest. RI: the release
	 * installs every law rule set the kind opens, so a first use is only the safety net for a rule set read before any
	 * release step ran: it is recorded as the system's (`first_use`) and logged like every install, never silently.
	 * Later versions are weighed by the release or installed by a person.
	 */
	private async installedVersion(template: AccountsTemplate): Promise<number> {
		const install = (await this.installs.list()).find((row) => row.code === template.code);
		if (install) return install.version;
		const version = latestVersion(template).version;
		await this.recordInstall({ code: template.code, version, actor: { by: 'system', reason: 'first_use' } });
		return version;
	}

	/** The report layouts installed for the company (statements, R1), each at its installed version. */
	async installedReports(): Promise<
		{ code: string; name: string; version: number; content: ReportTemplateContent }[]
	> {
		await this.ensureLibrary();
		const [templates, installs] = await Promise.all([this.templates.list(), this.installs.list()]);
		return installs.flatMap((install) => {
			const template = templates.find((t) => t.code === install.code);
			const version = template?.versions.find((v) => v.version === install.version);
			return template && version?.content.kind === 'report'
				? [{ code: template.code, name: template.name, version: install.version, content: version.content }]
				: [];
		});
	}

	/**
	 * F-01: a tax rule set as the company uses it — the version installed (the newest, recorded on first use) — or null.
	 * Its entries apply by their own law dates; the version's date is only the day it was published.
	 */
	async installedRuleSet(code: string): Promise<InstalledRuleSet | null> {
		await this.ensureLibrary();
		const template = await this.templates.findByCode(code);
		if (!template?.versions.length) return null;
		const installed = await this.installedVersion(template);
		const version = template.versions.find((v) => v.version === installed);
		return version?.content.kind === 'taxRules'
			? { code, version: version.version, entries: (version.content as TaxRuleSetContent).entries }
			: null;
	}

	/**
	 * Every entry of a tax rule set's installed version; with a day, only those in force on it (any kind). A calendar over
	 * many periods (RS-DUE, RS-TDS-DUE) reads them all and picks by each period's own date.
	 */
	async ruleSetEntries(code: string, day?: string): Promise<TaxRuleEntry[]> {
		const set = await this.installedRuleSet(code);
		if (!set) return [];
		return day === undefined ? set.entries : entriesInForce(set.entries, day);
	}

	/** Who look-ups are for: the company's kind and, from its kind effects, its TDS deductor class. */
	private async scope(): Promise<RuleScope> {
		const kind = await this.kind();
		return { kind, deductor: kindEffects(kind).tdsDeductorClass };
	}

	/**
	 * F-01: the entries of a rule set in force on a document's day for the company (and a State, when given), each with
	 * the reference the document keeps.
	 */
	async rulesOn(code: string, day: string, scope: Pick<RuleScope, 'state'> = {}): Promise<RuleHit[]> {
		const set = await this.installedRuleSet(code);
		if (!set) return [];
		const entries = entriesInForce(set.entries, day, { ...(await this.scope()), ...scope });
		return entries.map((entry) => ({ entry, ref: ruleRef(code, set.version, set.entries, entry) }));
	}

	/**
	 * F-01: one entry of a key in force on a day for the company, with its reference, or null. With `testedOn`, the day
	 * is the one the law tests the key on and an entry testing another day is refused (`rule_test_date:…`).
	 */
	async ruleOn(
		code: string,
		key: string,
		day: string,
		options: { code?: string; state?: string; testedOn?: RuleTestDate } = {},
	): Promise<RuleHit | null> {
		const set = await this.installedRuleSet(code);
		if (!set) return null;
		const scope = { ...(await this.scope()), state: options.state ?? null };
		const entry = options.testedOn
			? entryTestedOn(set.entries, key, { date: options.testedOn, day }, scope, options.code)
			: entryInForce(set.entries, key, day, scope, options.code);
		return entry ? { entry, ref: ruleRef(code, set.version, set.entries, entry) } : null;
	}

	/**
	 * D2's "What": the reverse-charge list (RS-RCM) in force on the day the supply was received, for this company's
	 * kind. Each choice names the rule set and version it came from, so a self-invoice keeps the rule it was made with.
	 */
	async rcmChoices(day: string): Promise<RcmChoice[]> {
		const set = await this.installedRuleSet('RS-RCM');
		if (!set) return [];
		const kind = await this.kind();
		return entriesOn(set.entries, kind, day).flatMap(
			(entry) => rcmChoiceOf(entry, { code: set.code, version: set.version }) ?? [],
		);
	}

	/**
	 * A limit from the limits rule set (RS-LIMITS) in force on a day for this company's kind, in rupees, from the
	 * version the company has installed (accounts brief O4: cash paid to one person in a day). Null when there is none.
	 */
	async limitOn(key: string, day: string): Promise<number | null> {
		return (await this.ruleOn('RS-LIMITS', key, day))?.entry.limitINR ?? null;
	}

	/**
	 * MC-01: the TDS sections a payment of a day can deduct under for the company, each with whether it has to deduct
	 * (its deductor class from its kind, the preceding year's confirmed turnover against RS-LIMITS) and the reference the
	 * deduction keeps. `day` is TDS's test day: the earlier of credit in the books and payment (core `tdsTestDay`).
	 */
	async tdsSectionsOn(day: string): Promise<(TdsSection & { ref: RuleEntryRef })[]> {
		const set = await this.installedRuleSet('RS-TDS');
		if (!set) return [];
		// One after the other: closing a year asks for them in its own step.
		const profile = await this.company.getProfile();
		const limits = await this.ruleSetEntries('RS-LIMITS');
		const scope = await this.scope();
		// The year before, by the company's own year (Settings › Company); until the profile is saved, that
		// setting's own default, never a month written here.
		const year = precedingFinancialYear(day, yearStartMonthOf(profile));
		const facts = {
			deductor: scope.deductor as NonNullable<RuleScope['deductor']>,
			turnover: profile ? turnoverOf(profile, year) : null,
			limits,
		};
		return tdsSectionsFor(set.entries, facts, day, scope).map((section) => ({
			...section,
			ref: ruleRef(set.code, set.version, set.entries, section.entry),
		}));
	}

	/**
	 * F-01: what a version of a tax rule set (the draft as it would publish, when none is named) would change against the
	 * version the company uses: the documents of still-open periods whose figures would differ, and how many documents
	 * of filed or locked periods keep theirs. Nothing is recomputed.
	 */
	async ruleImpact(code: string, version?: number): Promise<RuleImpactAnswer> {
		const { template, entries, version: candidate } = await this.candidate(code, version);
		const { impact } = await this.impactOf(template, entries, candidate);
		return this.named(template, entries, impact);
	}

	/** SA-04: an impact with what each entry is called, and whether the set's documents can be listed at all. */
	private named(template: AccountsTemplate, candidate: TaxRuleEntry[], impact: RuleImpact): RuleImpactAnswer {
		// A rule set's versions are all rule sets (publishing refuses a draft of another type).
		const entriesOf = (version: number) =>
			(template.versions.find((each) => each.version === version)?.content as TaxRuleSetContent | undefined)
				?.entries ?? [];
		return {
			...impact,
			documents: impact.documents.map((row) => ({
				...row,
				usedName: entryOfRef(entriesOf(row.used.version), row.used)?.name ?? null,
				wouldUseName: row.wouldUse && (candidate[row.wouldUse.entry] as TaxRuleEntry).name,
			})),
			listed: this.covers(template.code),
		};
	}

	/** Whether every area that reads a rule set reports its documents (`RuleUseRegistry.covers`). */
	private covers(code: string): boolean {
		return this.uses?.covers(code) ?? false;
	}

	/**
	 * RI: what a version would change (`ruleImpact`), the law days it changes, and whether every reader of the set
	 * reports its documents (`RuleUseRegistry.covers`): what the release weighs before installing a newer law version.
	 */
	async weigh(code: string, version?: number): Promise<RuleWeight> {
		const { template, entries, version: candidate } = await this.candidate(code, version);
		return { ...(await this.impactOf(template, entries, candidate)), covered: this.covers(code) };
	}

	/** The entries a question about a version is asked of: the version named, else the draft as it would publish. */
	private async candidate(
		code: string,
		version?: number,
	): Promise<{ template: AccountsTemplate; entries: TaxRuleEntry[]; version: number }> {
		const template = await this.get(code);
		const named = version === undefined ? null : template.versions.find((v) => v.version === version);
		if (version !== undefined && !named) throw new NotFoundException(accountsRefusal('template_version_not_found'));
		const content = named ? named.content : template.draft?.content;
		if (content?.kind !== 'taxRules') throw new BadRequestException(accountsRefusal('template_not_rule_set'));
		const candidateVersion = named?.version ?? (template.versions.length ? latestVersion(template).version + 1 : 1);
		return { template, entries: content.entries, version: candidateVersion };
	}

	private async impactOf(
		template: AccountsTemplate,
		candidate: TaxRuleEntry[],
		version: number,
	): Promise<Omit<RuleWeight, 'covered'>> {
		const install = (await this.installs.list()).find((row) => row.code === template.code);
		const inUse = template.versions.find((v) => v.version === install?.version)?.content;
		const before = inUse?.kind === 'taxRules' ? inUse.entries : [];
		const span = changedSpan(before, candidate);
		const [uses, locks, scope] = await Promise.all([
			span && this.uses ? this.uses.usesOf(template.code, span) : [],
			this.periods?.list() ?? [],
			this.scope(),
		]);
		// A rule set's versions are all rule sets (publishing refuses a draft of another type).
		const versions = new Map(template.versions.map((v) => [v.version, (v.content as TaxRuleSetContent).entries]));
		const impact = ruleImpact({
			setCode: template.code,
			version,
			candidate,
			versions,
			uses,
			scope,
			lockedMonths: new Set(locks.filter((lock) => lock.state === 'locked').map((lock) => lock.month)),
		});
		return { impact, span };
	}

	/** A save refused because someone saved since: said in words. */
	private async saveOrConflict(template: AccountsTemplate, expectedUpdatedAt: string): Promise<AccountsTemplate> {
		try {
			await this.templates.save(template, expectedUpdatedAt);
		} catch (error) {
			if ((error as Error).message === 'template_changed')
				throw new ConflictException(accountsRefusal('template_changed'));
			throw error;
		}
		return template;
	}

	private async insertOrConflict(template: AccountsTemplate): Promise<AccountsTemplate> {
		try {
			await this.templates.insert(template);
		} catch (error) {
			if ((error as Error).message === 'duplicate_template_code')
				throw new ConflictException(accountsRefusal('duplicate_template_code'));
			throw error;
		}
		return template;
	}

	/** AT2 New template: a draft only (nothing uses it until it is published), empty or from another's newest version. */
	async create(write: TemplateNew, by: string | null, now = new Date()): Promise<AccountsTemplate> {
		await this.ensureLibrary();
		// A tax rule set's list is chosen here (AT5-D1).
		let content =
			write.kind === 'taxRules'
				? { kind: 'taxRules' as const, list: write.list, entries: [] }
				: EMPTY[write.kind];
		if (write.startFrom) {
			const from = await this.get(write.startFrom);
			if (from.kind !== write.kind || !from.versions.length)
				throw new BadRequestException(accountsRefusal('template_start_not_usable'));
			content = latestVersion(from).content;
		}
		const at = now.toISOString();
		return this.insertOrConflict({
			id: `tpl_${write.code.toLowerCase().replace(/-/g, '_')}`,
			code: write.code,
			kind: write.kind,
			name: write.name,
			description: write.description,
			appliesTo: write.appliesTo,
			versions: [],
			draft: { content, validFrom: istDay(now), source: '', notes: '', savedAt: at, savedBy: by },
			createdAt: at,
			updatedAt: at,
		});
	}

	/** AT3 Save draft. */
	async saveDraft(code: string, write: TemplateDraftWrite, by: string | null, now = new Date()) {
		const template = await this.get(code);
		const at = now.toISOString();
		return this.saveOrConflict(
			{
				...template,
				draft: {
					content: write.content,
					validFrom: write.validFrom,
					source: write.source,
					notes: write.notes,
					savedAt: at,
					savedBy: by,
				},
				updatedAt: at,
			},
			write.expectedUpdatedAt,
		);
	}

	/**
	 * AT3 "Changes from vN" and AT5 "Compare with vN": what the draft changes against the newest version, for a chart or a
	 * tax rule set (a report's comes with its builder).
	 */
	async changes(code: string): Promise<TemplateChanges | null> {
		const template = await this.get(code);
		const draft = template.draft?.content;
		const latest = template.versions.length ? latestVersion(template).content : null;
		if (draft?.kind === 'chart') return chartChanges(latest?.kind === 'chart' ? latest : null, draft);
		if (draft?.kind === 'taxRules') return ruleSetChanges(latest?.kind === 'taxRules' ? latest : null, draft);
		return null;
	}

	/**
	 * AT3 Publish vN: every publishing check passes, then the draft becomes the next version (CA review pending). A tax
	 * rule set's answer carries what the new version would change once the company uses it (F-01): an entry may start
	 * before the day it is published, and the documents of still-open periods it reaches are listed, never recomputed.
	 */
	async publish(
		code: string,
		write: TemplatePublish,
		by: string | null,
		now = new Date(),
	): Promise<TemplatePublished> {
		const template = await this.get(code);
		// Somebody else's newer draft is said first: its problems are not the ones of the draft this person has open.
		if (template.updatedAt !== write.expectedUpdatedAt)
			throw new ConflictException(accountsRefusal('template_changed'));
		const problems = publishProblems(template, await this.templates.list());
		if (problems.length)
			throw new BadRequestException({
				message: String(problems[0]),
				issues: problems.flatMap((problem) => codedRefusal(problem, problem, 'draft').issues),
			});
		const saved = await this.saveOrConflict(publishDraft(template, by, now.toISOString()), write.expectedUpdatedAt);
		const newest = latestVersion(saved);
		if (newest.content.kind !== 'taxRules') return { ...saved, impact: null };
		const { entries } = newest.content;
		const { impact } = await this.impactOf(saved, entries, newest.version);
		return { ...saved, impact: this.named(saved, entries, impact) };
	}

	/** AT4 "From template": each installed chart template, as "CH-COMMON v2", with the keys it holds. */
	async installedCharts(): Promise<{ label: string; keys: ReadonlySet<string> }[]> {
		await this.ensureLibrary();
		const [templates, installs] = await Promise.all([this.templates.list(), this.installs.list()]);
		return installs.flatMap((install) => {
			const version = templates
				.find((t) => t.code === install.code)
				?.versions.find((v) => v.version === install.version);
			if (version?.content.kind !== 'chart') return [];
			const items = [...version.content.groups, ...version.content.ledgers];
			return [{ label: `${install.code} v${install.version}`, keys: new Set(items.map((item) => item.key)) }];
		});
	}

	/** AT2 Import: a template saved from another deployment keeps its code and versions; a code taken here is refused. */
	async importTemplate(template: AccountsTemplate, now = new Date()): Promise<AccountsTemplate> {
		await this.ensureLibrary();
		const at = now.toISOString();
		return this.insertOrConflict({
			...template,
			id: `tpl_${template.code.toLowerCase().replace(/-/g, '_')}`,
			createdAt: at,
			updatedAt: at,
		});
	}
}
