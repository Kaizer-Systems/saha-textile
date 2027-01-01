import { runReleaseSteps, type ReleaseStepEvent } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import {
	releaseIdOf,
	releaseRuleUseSources,
	templateInstallsReleaseStep,
	templateInstallsStep,
} from '../src/accounts-templates/template-installs-release';
import type { ReleaseAction } from '../src/accounts-templates/template-installs.service';

/** RI (owner-approved 12 Dec 2026): the release step for law rule sets and templates. */

const made = vi.hoisted(() => ({ classes: [] as string[] }));

vi.mock('@saha-textile/adapters-db-mongo', () => {
	const store = (name: string) =>
		class {
			constructor() {
				made.classes.push(name);
			}
		};
	return {
		MongoAccountsTemplateRepository: store('templates'),
		MongoAdminUserRepository: store('admins'),
		MongoAuditLogRepository: store('audit'),
		MongoCompanyRepository: store('company'),
		MongoLawUpdatesRepository: store('lawUpdates'),
		MongoPayrollRunRepository: store('runs'),
		MongoPeriodLockRepository: store('periods'),
		MongoTdsRepository: store('tds'),
		MongoTemplateInstallRepository: store('installs'),
		MongoTransactionManager: store('transactions'),
	};
});

const NOW = new Date('2026-12-12T06:00:00.000Z');
const RELEASE = '20261212-113000-abcdef12';
const install: ReleaseAction = {
	type: 'install',
	code: 'RS-GST',
	from: null,
	version: 1,
	reason: 'new_rule_set',
	keptLocked: 0,
};

const workWith = (plans: ReleaseAction[][], done: string[] = ['RS-GST v1 installed (new rule set)']) => ({
	releasePlan: vi.fn(async () => plans.shift() ?? []),
	applyRelease: vi.fn(async () => done),
	releaseCheck: vi.fn(async () => ({ ok: true, detail: 'every law rule set is installed at its newest version' })),
});

describe('the law rule sets release step (RI)', () => {
	it('installs what the plan says, planned again when it runs, and checks it', async () => {
		const work = workWith([[install], [install]]);
		const events: ReleaseStepEvent[] = [];
		const result = await runReleaseSteps([templateInstallsStep(work, RELEASE, () => NOW)], (e) => events.push(e));
		expect(result).toEqual({ ran: ['accounts-templates'], skipped: [] });
		expect(events.map((e) => [e.phase, e.detail])).toEqual([
			['start', 'Law rule sets and templates'],
			['run', 'RS-GST v1 to install (new rule set)'],
			['check', 'RS-GST v1 installed (new rule set)'],
			['done', 'every law rule set is installed at its newest version'],
		]);
		expect(work.releasePlan).toHaveBeenCalledWith(RELEASE, NOW);
		expect(work.applyRelease).toHaveBeenCalledWith([install], RELEASE, NOW);
		expect(events[0]?.cadence).toBe('every-release');
	});

	it('has nothing to do on a second run, and says so when the plan emptied meanwhile', async () => {
		const events: ReleaseStepEvent[] = [];
		await runReleaseSteps([templateInstallsStep(workWith([]), RELEASE)], (e) => events.push(e));
		expect(events.at(-1)).toMatchObject({
			phase: 'skip',
			detail: 'nothing to install, wait or raise again; every law rule set is installed at its newest version',
		});
		const emptied = templateInstallsStep(workWith([[install], []], []), RELEASE);
		expect(await emptied.needed()).toMatchObject({ needed: true });
		expect(await emptied.run()).toBe('nothing left to do');
	});

	it('is wired to the API’s own database, with the rule-use sources the areas register', async () => {
		made.classes = [];
		// TDS names the deductions a newer version would touch, and payroll its runs, each read from its own store.
		expect(releaseRuleUseSources().map((source) => source.sets)).toEqual([['RS-TDS'], ['RS-LABOUR']]);
		expect([...made.classes].sort()).toEqual([
			'audit',
			'company',
			'installs',
			'runs',
			'tds',
			'templates',
			'transactions',
		]);
		made.classes = [];
		const step = templateInstallsReleaseStep(RELEASE, [{ sets: ['RS-RCM'], usesOf: async () => [] }]);
		expect(step.key).toBe('accounts-templates');
		expect([...made.classes].sort()).toEqual([
			'admins',
			'audit',
			'company',
			'installs',
			'lawUpdates',
			'periods',
			'templates',
			'transactions',
		]);
		expect(templateInstallsReleaseStep(RELEASE).label).toBe('Law rule sets and templates');
	});
});

describe('the release’s id', () => {
	it('is the one the deploy names, or local with the time', () => {
		expect(releaseIdOf(['node', 'release-steps.js'], NOW)).toBe('local-20261212-060000');
		expect(releaseIdOf(['node', 'release-steps.js', '--release', RELEASE, '--postal-places'])).toBe(RELEASE);
		expect(() => releaseIdOf(['node', 'release-steps.js', '--release'])).toThrow('--release needs the release id');
		expect(() => releaseIdOf(['--release', 'bad id'])).toThrow('--release needs the release id');
	});
});
