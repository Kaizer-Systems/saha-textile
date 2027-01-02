import {
	MongoAccountsTemplateRepository,
	MongoAdminUserRepository,
	MongoAuditLogRepository,
	MongoCompanyRepository,
	MongoLawUpdatesRepository,
	MongoPayrollRunRepository,
	MongoPeriodLockRepository,
	MongoTdsRepository,
	MongoTemplateInstallRepository,
	MongoTransactionManager,
} from '@saha-textile/adapters-db-mongo';
import { ReleaseId } from '@saha-textile/contracts';
import type { ReleaseStep, RuleUseSource } from '@saha-textile/core-domain';

import { tdsRuleUseSource } from '../ledger/tds-rule-uses';
import { labourRuleUseSource } from '../payroll/pension-law';
import { AccountsTemplatesService } from './accounts-templates.service';
import { RuleUseRegistry } from './rule-use-registry';
import { actionWords, type ReleaseAction, TemplateInstallsService } from './template-installs.service';

type ReleaseWork = Pick<TemplateInstallsService, 'releasePlan' | 'applyRelease' | 'releaseCheck'>;

const listed = (plan: readonly ReleaseAction[], done: boolean) =>
	plan.map((action) => actionWords(action, done)).join('; ');

/**
 * RI (owner-approved 12 Dec 2026): the release step for law rule sets and templates. It runs with the other release
 * steps before the apps switch, under the server's change lock (the deploy holds it while it runs), and with
 * `pnpm local:refresh`. A brand-new law rule set the kind opens is installed by the release; a newer law version is
 * installed when it changes no recorded document and otherwise left waiting for a person with what it would change;
 * every "Not now" is raised again. Each change is in Governance › Audit, by the release (`{ by: 'release' }`). A second
 * run finds nothing to do.
 */
export function templateInstallsStep(
	work: ReleaseWork,
	release: string,
	now: () => Date = () => new Date(),
): ReleaseStep {
	return {
		key: 'accounts-templates',
		label: 'Law rule sets and templates',
		cadence: 'every-release',
		needed: async () => {
			const plan = await work.releasePlan(release, now());
			return plan.length
				? { needed: true, reason: listed(plan, false) }
				: { needed: false, reason: 'nothing to install, wait or raise again' };
		},
		run: async () => {
			// Planned again here, so what runs is what the books hold at this moment.
			const plan = await work.releasePlan(release, now());
			const done = await work.applyRelease(plan, release, now());
			return done.length ? done.join('; ') : 'nothing left to do';
		},
		check: () => work.releaseCheck(),
	};
}

/**
 * RI: the rule-use sources the release step reads: the same documents each area registers with `RuleUseRegistry` in the
 * API. The TDS sections (RS-TDS) are reported by the deductions that read them, and the labour law values (RS-LABOUR) by
 * the payrolls that left draft, so a newer version of either is installed by the release when it changes none of them. A
 * rule set no source names still waits as `unlisted` when a
 * newer version changes days already past: its readers keep no rule references yet.
 */
export function releaseRuleUseSources(): RuleUseSource[] {
	// The sources read the company's installed versions through their own reader, with no registry behind it.
	const templates = new AccountsTemplatesService(
		new MongoAccountsTemplateRepository(),
		new MongoTemplateInstallRepository(),
		new MongoCompanyRepository(),
		null,
		null,
		new MongoAuditLogRepository(),
		null,
		new MongoTransactionManager(),
	);
	return [
		tdsRuleUseSource(new MongoTdsRepository(), templates),
		labourRuleUseSource(new MongoPayrollRunRepository(), templates),
	];
}

/** The step wired to the API's own database: the release runs it with no API around it. */
export function templateInstallsReleaseStep(
	release: string,
	sources: readonly RuleUseSource[] = releaseRuleUseSources(),
): ReleaseStep {
	const installs = new MongoTemplateInstallRepository();
	const audit = new MongoAuditLogRepository();
	const transactions = new MongoTransactionManager();
	const registry = new RuleUseRegistry();
	for (const source of sources) registry.register(source);
	const templates = new AccountsTemplatesService(
		new MongoAccountsTemplateRepository(),
		installs,
		new MongoCompanyRepository(),
		new MongoPeriodLockRepository(),
		registry,
		audit,
		new MongoAdminUserRepository(),
		transactions,
	);
	return templateInstallsStep(
		new TemplateInstallsService(templates, installs, new MongoLawUpdatesRepository(), audit, transactions),
		release,
	);
}

/**
 * RI: the release's id, which the installs it makes name: `--release <id>` (the deploy passes the release folder's
 * name, `yyyymmdd-hhmmss-<commit>`), else `local-<yyyymmdd-hhmmss>` (UTC) for a run on a computer.
 */
export function releaseIdOf(argv: readonly string[], now = new Date()): string {
	const at = argv.indexOf('--release');
	if (at < 0) return `local-${now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')}`;
	const id = ReleaseId.safeParse(argv[at + 1]);
	if (!id.success) throw new Error('--release needs the release id: letters, digits, dots, dashes or underscores');
	return id.data;
}
