import { ConflictException } from '@nestjs/common';
import type {
	AccountsTemplate,
	LawUpdateSettings,
	RuleImpact,
	TemplateInstall,
	TemplateWaiting,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesController } from '../src/accounts-templates/accounts-templates.controller';
import {
	actionWords,
	type ReleaseAction,
	TemplateInstallsService,
} from '../src/accounts-templates/template-installs.service';

import { installRow } from './accounts-templates-memory';

/**
 * How rule sets and templates install (owner-approved 12 Dec 2026, builder RI): the release step's plan and work, its
 * check, what needs a person (worklist, bell, Go Live check), "Not now" and the law updates setting.
 */

const NOW = new Date('2026-12-12T06:00:00.000Z');
const EARLIER = '2026-12-01T06:00:00.000Z';
const RELEASE = '20261212-113000-abcdef12';

const template = (
	code: string,
	kind: AccountsTemplate['kind'],
	versions: number[],
	appliesTo: AccountsTemplate['appliesTo'] = { all: true, kinds: [] },
): AccountsTemplate =>
	({
		id: `tpl_${code}`,
		code,
		kind,
		name: `${code} name`,
		appliesTo,
		versions: versions.map((version) => ({
			version,
			validFrom: `2026-0${version}-01`,
			publishedAt: `2026-0${version}-01T00:00:00.000Z`,
		})),
	}) as unknown as AccountsTemplate;
const install = (code: string, version: number, over: Partial<TemplateInstall> = {}) =>
	installRow({ code, version, installedAt: EARLIER, installedBy: null, ...over });
const wait = (version: number, over: Partial<TemplateWaiting> = {}): TemplateWaiting => ({
	version,
	documents: 1,
	keptLocked: 0,
	cause: 'documents',
	since: EARLIER,
	release: 'old-release',
	...over,
});
const notNow = (version: number) => ({ version, at: EARLIER, by: 'usr_ca', reason: '' });
const impactOf = (documents: number, keptLocked = 0): RuleImpact => ({
	setCode: 'RS-X',
	version: 2,
	documents: Array.from({ length: documents }, (_, i) => ({ documentId: `doc_${i}` })) as never,
	keptLocked,
});

interface Weight {
	impact: RuleImpact;
	span: { from: string; to: string | null } | null;
	covered: boolean;
}

function setup(
	library: AccountsTemplate[],
	rows: TemplateInstall[],
	options: {
		weights?: Record<string, Weight>;
		mode?: LawUpdateSettings['lawUpdates'];
		booksSetUp?: boolean;
		saveFails?: Error;
	} = {},
) {
	const installs = {
		rows,
		list: async () => [...rows],
		save: vi.fn(async (row: TemplateInstall) => {
			const at = rows.findIndex((r) => r.code === row.code);
			if (at >= 0) rows.splice(at, 1, row);
			else rows.push(row);
		}),
	};
	let stored: LawUpdateSettings = {
		lawUpdates: options.mode ?? 'automatic',
		revision: 0,
		updatedAt: null,
		updatedBy: null,
	};
	const settings = {
		get: async () => stored,
		save: vi.fn(async (next: LawUpdateSettings, expected: string | null) => {
			if (options.saveFails) throw options.saveFails;
			if (expected !== stored.updatedAt) throw new Error('law_updates_changed');
			stored = next;
		}),
	};
	const templates = {
		all: async () => library,
		kind: async () => 'proprietorship' as const,
		get: async (code: string) => library.find((t) => t.code === code) as AccountsTemplate,
		library: vi.fn(async () => [{ code: 'library' }]),
		booksSetUp: async () => options.booksSetUp ?? true,
		weigh: vi.fn(
			async (code: string) =>
				options.weights?.[code] ?? {
					impact: impactOf(0),
					span: { from: '2027-04-01', to: null },
					covered: false,
				},
		),
		recordInstall: vi.fn(async () => undefined),
	};
	const audit = { append: vi.fn(async (entry: unknown) => entry) };
	const service = new TemplateInstallsService(templates as never, installs, settings, audit as never);
	return { service, installs, settings, templates, audit };
}

describe('the release step’s plan (RI)', () => {
	const library = [
		template('RS-NEW', 'taxRules', [1, 2]),
		template('RS-NODOC', 'taxRules', [1, 2]),
		template('RS-DOCS', 'taxRules', [1, 2]),
		template('RS-SAMEWAIT', 'taxRules', [1, 2]),
		template('RS-MOREDOCS', 'taxRules', [1, 3]),
		template('RS-NEWER', 'taxRules', [1, 2, 3]),
		template('RS-PAST', 'taxRules', [1, 2]),
		template('RS-STALE', 'taxRules', [1]),
		template('CH-COMMON', 'chart', [1, 2]),
	];
	const rows = () => [
		install('RS-NODOC', 1, { notNow: notNow(2) }),
		install('RS-DOCS', 1),
		install('RS-SAMEWAIT', 1, { waiting: wait(2) }),
		install('RS-MOREDOCS', 1, { waiting: wait(3) }),
		install('RS-NEWER', 1, { waiting: wait(2) }),
		install('RS-PAST', 1),
		install('RS-STALE', 1, { waiting: wait(2) }),
		install('CH-COMMON', 1, { notNow: notNow(2) }),
	];
	const future = { from: '2027-04-01', to: null };
	const weights: Record<string, Weight> = {
		'RS-NODOC': { impact: impactOf(0, 4), span: future, covered: false },
		'RS-DOCS': { impact: impactOf(2, 3), span: future, covered: true },
		'RS-SAMEWAIT': { impact: impactOf(1), span: future, covered: true },
		'RS-MOREDOCS': { impact: impactOf(4), span: future, covered: true },
		'RS-NEWER': { impact: impactOf(1), span: future, covered: true },
		'RS-PAST': { impact: impactOf(0), span: { from: '2025-04-01', to: null }, covered: false },
	};

	it('installs new rule sets and those changing no recorded document, leaves the rest waiting, and tidies the marks', async () => {
		const { service, templates } = setup(library, rows(), { weights });
		const plan = await service.releasePlan(RELEASE, NOW);
		expect(plan).toEqual([
			{ type: 'install', code: 'RS-NEW', from: null, version: 2, reason: 'new_rule_set', keptLocked: 0 },
			{ type: 'install', code: 'RS-NODOC', from: 1, version: 2, reason: 'no_documents', keptLocked: 4 },
			{
				type: 'wait',
				code: 'RS-DOCS',
				installed: 1,
				covered: true,
				waiting: wait(2, { documents: 2, keptLocked: 3, since: NOW.toISOString(), release: RELEASE }),
			},
			// The same version with other figures keeps when and by which release it was first left waiting.
			{ type: 'wait', code: 'RS-MOREDOCS', installed: 1, covered: true, waiting: wait(3, { documents: 4 }) },
			{
				type: 'wait',
				code: 'RS-NEWER',
				installed: 1,
				covered: true,
				waiting: wait(3, { since: NOW.toISOString(), release: RELEASE }),
			},
			{
				type: 'wait',
				code: 'RS-PAST',
				installed: 1,
				covered: false,
				waiting: wait(2, { documents: 0, cause: 'unlisted', since: NOW.toISOString(), release: RELEASE }),
			},
			{ type: 'clear', code: 'RS-STALE', version: 2 },
			// RS-NODOC's "Not now" goes with its install.
			{ type: 'raise', code: 'CH-COMMON', version: 2 },
		]);
		expect(templates.weigh).toHaveBeenCalledWith('RS-NEWER', 3);
	});

	it('leaves every law update waiting when the company always asks, but still installs a new rule set', async () => {
		const { service } = setup(
			[template('RS-NEW', 'taxRules', [1]), template('RS-NODOC', 'taxRules', [1, 2])],
			[install('RS-NODOC', 1)],
			{ mode: 'always_ask', weights: { 'RS-NODOC': { impact: impactOf(0), span: null, covered: true } } },
		);
		expect((await service.releasePlan(RELEASE, NOW)).map((a) => [a.type, a.code])).toEqual([
			['install', 'RS-NEW'],
			['wait', 'RS-NODOC'],
		]);
	});
});

describe('the release step’s work and check (RI)', () => {
	it('installs as the release, marks, takes off and raises again, each logged; skips a row gone meanwhile', async () => {
		const rows = [
			install('RS-DOCS', 1),
			install('RS-STALE', 1, { waiting: wait(2) }),
			install('CH-COMMON', 1, { notNow: notNow(2) }),
		];
		const { service, templates, audit } = setup([], rows);
		const waiting = wait(2, { documents: 2, since: NOW.toISOString(), release: RELEASE });
		const actions: ReleaseAction[] = [
			{ type: 'install', code: 'RS-NEW', from: null, version: 1, reason: 'new_rule_set', keptLocked: 0 },
			{ type: 'wait', code: 'RS-DOCS', installed: 1, waiting, covered: true },
			{ type: 'clear', code: 'RS-STALE', version: 2 },
			{ type: 'raise', code: 'CH-COMMON', version: 2 },
			{ type: 'wait', code: 'RS-GONE', installed: 1, waiting, covered: true },
		];
		const done = await service.applyRelease(actions, RELEASE, NOW);
		expect(done).toEqual([
			'RS-NEW v1 installed (new rule set)',
			'RS-DOCS v2 waits for a person (would change 2 documents of open periods; 0 in filed or locked periods keep theirs)',
			'RS-STALE: the waiting mark for v2 taken off (nothing newer to install)',
			'CH-COMMON v2: "Not now" raised again',
		]);
		expect(templates.recordInstall).toHaveBeenCalledWith(
			{
				code: 'RS-NEW',
				version: 1,
				actor: { by: 'release', release: RELEASE, reason: 'new_rule_set' },
				keptLocked: 0,
			},
			NOW,
		);
		expect(rows.find((r) => r.code === 'RS-DOCS')?.waiting).toEqual(waiting);
		expect(rows.find((r) => r.code === 'RS-STALE')?.waiting).toBeNull();
		expect(rows.find((r) => r.code === 'CH-COMMON')?.notNow).toBeNull();
		expect(audit.append.mock.calls.map(([entry]) => entry)).toEqual([
			expect.objectContaining({
				action: 'accounts.template.update_waiting',
				entityId: 'RS-DOCS',
				actorUserId: null,
				audience: 'system',
				entityType: 'accounts_template',
				retentionTier: 'books',
				metadata: {
					release: RELEASE,
					installed: 1,
					version: 2,
					documents: 2,
					keptLocked: 0,
					cause: 'documents',
					covered: true,
				},
			}),
			expect.objectContaining({
				action: 'accounts.template.update_waiting_cleared',
				metadata: { release: RELEASE, version: 2 },
			}),
			expect.objectContaining({
				action: 'accounts.template.not_now_raised',
				metadata: { release: RELEASE, version: 2 },
			}),
		]);
	});

	it('passes once every law rule set is installed and every newer version installed or waiting', async () => {
		const library = [template('RS-A', 'taxRules', [1]), template('RS-B', 'taxRules', [1, 2])];
		expect(await setup(library, [install('RS-B', 1)]).service.releaseCheck()).toEqual({
			ok: false,
			detail: 'not installed: RS-A',
		});
		expect(
			await setup(library, [install('RS-A', 1), install('RS-B', 1, { waiting: wait(1) })]).service.releaseCheck(),
		).toEqual({
			ok: false,
			detail: 'neither installed nor waiting: RS-B v2',
		});
		expect(
			await setup(library, [install('RS-A', 1), install('RS-B', 1, { waiting: wait(2) })]).service.releaseCheck(),
		).toEqual({
			ok: true,
			detail: 'every law rule set is installed; 1 update waiting for a person: RS-B v2',
		});
		expect(await setup(library, [install('RS-A', 1), install('RS-B', 2)]).service.releaseCheck()).toEqual({
			ok: true,
			detail: 'every law rule set is installed at its newest version',
		});
	});

	it('says each action in the deploy’s words, to do and done', () => {
		const install = (reason: 'new_rule_set' | 'no_documents' | 'no_figures_change'): ReleaseAction => ({
			type: 'install',
			code: 'RS-X',
			from: 1,
			version: 2,
			reason,
			keptLocked: 0,
		});
		expect(actionWords(install('no_documents'), false)).toBe('RS-X v2 to install (changes no recorded document)');
		expect(actionWords(install('no_figures_change'), true)).toBe('RS-X v2 installed (changes no figure)');
		const waitFor = (cause: TemplateWaiting['cause'], documents = 1): ReleaseAction => ({
			type: 'wait',
			code: 'RS-X',
			installed: 1,
			waiting: wait(2, { cause, documents, keptLocked: 2 }),
			covered: true,
		});
		expect(actionWords(waitFor('documents'), false)).toBe(
			'RS-X v2 to wait for a person (would change 1 document of open periods; 2 in filed or locked periods keep theirs)',
		);
		expect(actionWords(waitFor('always_ask'), true)).toBe(
			'RS-X v2 waits for a person (the company asks to see every law update)',
		);
		expect(actionWords(waitFor('unlisted'), true)).toBe(
			'RS-X v2 waits for a person (it changes days already past and the documents it may change cannot be listed)',
		);
		expect(actionWords({ type: 'clear', code: 'RS-X', version: 2 }, false)).toBe(
			'RS-X: the waiting mark for v2 to take off (nothing newer to install)',
		);
		expect(actionWords({ type: 'raise', code: 'RS-X', version: 2 }, false)).toBe(
			'RS-X v2: "Not now" to raise again',
		);
	});
});

describe('what needs a person (RI)', () => {
	const library = [
		template('RS-WAIT', 'taxRules', [1, 2]),
		template('RS-MISS', 'taxRules', [1]),
		template('CH-COMMON', 'chart', [1, 2]),
		template('CH-PROP', 'chart', [1]),
		template('RS-LATER', 'taxRules', [1, 2]),
	];
	const rows = () => [
		install('RS-WAIT', 1, { waiting: wait(2, { documents: 3, keptLocked: 1 }) }),
		install('CH-COMMON', 1),
		install('RS-LATER', 1, { notNow: notNow(2) }),
	];

	it('counts the waiting, available and missing templates for the bell and the Go Live check', async () => {
		const attention = await setup(library, rows()).service.attention();
		expect(attention).toMatchObject({ waiting: 1, available: 2, missing: 2 });
		expect(attention.rows.map((r) => [r.code, r.state])).toEqual([
			['CH-COMMON', 'available'],
			['CH-PROP', 'missing'],
			['RS-LATER', 'available'],
			['RS-MISS', 'missing'],
			['RS-WAIT', 'waiting'],
		]);
	});

	it('gives worklist rows to those who may install templates, leaving out a "Not now"', async () => {
		const { service } = setup(library, rows());
		expect(await service.worklistRows(undefined)).toEqual([]);
		expect(await service.worklistRows({ userId: 'adm_staff', permissions: ['accounts.index'] } as never)).toEqual(
			[],
		);
		const found = await service.worklistRows({
			userId: 'adm_ca',
			permissions: ['accounts_template.edit'],
		} as never);
		expect(found).toEqual([
			{
				id: 'template_update_available:CH-COMMON:2',
				kind: 'template_update_available',
				needs: 'check',
				area: 'accounts',
				params: { code: 'CH-COMMON', name: 'CH-COMMON name', version: 2, installed: 1, kind: 'chart' },
				askedBy: null,
				since: '2026-02-01T00:00:00.000Z',
				open: { path: ['/setting/accounts-templates'], query: { update: 'CH-COMMON' } },
				answerable: false,
			},
			{
				id: 'template_missing:CH-PROP',
				kind: 'template_missing',
				needs: 'fix',
				area: 'setup',
				params: { code: 'CH-PROP', name: 'CH-PROP name', version: 1, kind: 'chart' },
				askedBy: null,
				since: '2026-01-01T00:00:00.000Z',
				open: { path: ['/setting/accounts-templates'], query: { install: 'CH-PROP' } },
				answerable: false,
			},
			expect.objectContaining({ id: 'template_missing:RS-MISS' }),
			{
				id: 'template_update_waiting:RS-WAIT:2',
				kind: 'template_update_waiting',
				needs: 'check',
				area: 'accounts',
				params: {
					code: 'RS-WAIT',
					name: 'RS-WAIT name',
					version: 2,
					installed: 1,
					documents: 3,
					keptLocked: 1,
					cause: 'documents',
				},
				askedBy: null,
				since: EARLIER,
				open: { path: ['/setting/accounts-templates'], query: { update: 'RS-WAIT' } },
				answerable: false,
			},
		]);
	});
});

describe('"Not now" (RI)', () => {
	const library = [template('RS-WAIT', 'taxRules', [1, 2]), template('RS-DRAFT', 'taxRules', [])];

	it('puts off the newest version once, logged with what a release recorded', async () => {
		const rows = [install('RS-WAIT', 1, { waiting: wait(2, { documents: 3 }) })];
		const { service, audit, templates } = setup(library, rows);
		const write = { version: 2, reason: 'The CA reads it on Monday' };
		expect(await service.notNow('RS-WAIT', write, 'adm_ca', NOW)).toEqual([{ code: 'library' }]);
		expect(rows[0]?.notNow).toEqual({ version: 2, at: NOW.toISOString(), by: 'adm_ca', reason: write.reason });
		await service.notNow('RS-WAIT', write, 'adm_ca', NOW);
		expect(audit.append).toHaveBeenCalledOnce();
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'accounts.template.not_now',
				actorUserId: 'adm_ca',
				audience: 'admin',
				entityId: 'RS-WAIT',
				metadata: { installed: 1, version: 2, reason: write.reason, documents: 3, cause: 'documents' },
			}),
			{},
		);
		expect(templates.library).toHaveBeenCalledTimes(2);
	});

	it('logs a "Not now" on a version no release left waiting without figures', async () => {
		const { service, audit } = setup(library, [install('RS-WAIT', 1)]);
		await service.notNow('RS-WAIT', { version: 2, reason: '' }, null, NOW);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				audience: 'system',
				metadata: expect.objectContaining({ documents: null, cause: null }),
			}),
			{},
		);
	});

	it('refuses a template never installed, one with no version, another version, or one with nothing newer', async () => {
		const refused = { response: { issues: [{ code: 'template_not_waiting' }] } };
		await expect(
			setup(library, []).service.notNow('RS-WAIT', { version: 2, reason: '' }, null),
		).rejects.toMatchObject(refused);
		await expect(
			setup(library, [install('RS-DRAFT', 1)]).service.notNow('RS-DRAFT', { version: 1, reason: '' }, null),
		).rejects.toMatchObject(refused);
		const one = setup(library, [install('RS-WAIT', 1)]).service;
		await expect(one.notNow('RS-WAIT', { version: 1, reason: '' }, null)).rejects.toBeInstanceOf(ConflictException);
		const current = setup(library, [install('RS-WAIT', 2)]).service;
		await expect(current.notNow('RS-WAIT', { version: 2, reason: '' }, null)).rejects.toMatchObject(refused);
	});
});

describe('the law updates setting (RI)', () => {
	it('reads automatic until saved, saves over the copy read with the revision, and logs the change', async () => {
		const { service, audit } = setup([], []);
		expect((await service.lawUpdates()).lawUpdates).toBe('automatic');
		const saved = await service.saveLawUpdates(
			{ lawUpdates: 'always_ask', expectedUpdatedAt: null },
			'adm_ca',
			NOW,
		);
		expect(saved).toEqual({
			lawUpdates: 'always_ask',
			revision: 1,
			updatedAt: NOW.toISOString(),
			updatedBy: 'adm_ca',
		});
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'accounts.template.law_updates',
				entityType: 'company_setting',
				entityId: 'lawUpdates',
				diffs: [{ field: 'lawUpdates', before: 'automatic', after: 'always_ask' }],
			}),
			{},
		);
		await expect(
			service.saveLawUpdates({ lawUpdates: 'automatic', expectedUpdatedAt: null }, 'adm_ca', NOW),
		).rejects.toMatchObject({ response: { issues: [{ code: 'law_updates_changed' }] } });
	});

	it('passes on a failure of another kind', async () => {
		const { service } = setup([], [], { saveFails: new Error('connection lost') });
		await expect(
			service.saveLawUpdates({ lawUpdates: 'automatic', expectedUpdatedAt: null }, null),
		).rejects.toThrow('connection lost');
	});
});

describe('the RI routes', () => {
	it('answers attention, the setting and "Not now" from the installs service', async () => {
		const installs = {
			attention: vi.fn(async () => ({ rows: [] })),
			lawUpdates: vi.fn(async () => ({ lawUpdates: 'automatic' })),
			saveLawUpdates: vi.fn(async () => ({})),
			notNow: vi.fn(async () => []),
		};
		const routes = new AccountsTemplatesController({} as never, installs as never);
		const principal = { userId: 'adm_ca' } as never;
		await routes.attention();
		await routes.lawUpdates();
		await routes.saveLawUpdates({ lawUpdates: 'always_ask', expectedUpdatedAt: null }, principal);
		await routes.saveLawUpdates({ lawUpdates: 'always_ask', expectedUpdatedAt: null });
		await routes.notNow('RS-TDS', { version: 3, reason: '' }, principal);
		await routes.notNow('RS-TDS', { version: 3, reason: '' });
		expect(installs.attention).toHaveBeenCalledOnce();
		expect(installs.lawUpdates).toHaveBeenCalledOnce();
		expect(installs.saveLawUpdates.mock.calls).toEqual([
			[{ lawUpdates: 'always_ask', expectedUpdatedAt: null }, 'adm_ca'],
			[{ lawUpdates: 'always_ask', expectedUpdatedAt: null }, null],
		]);
		expect(installs.notNow.mock.calls).toEqual([
			['RS-TDS', { version: 3, reason: '' }, 'adm_ca'],
			['RS-TDS', { version: 3, reason: '' }, null],
		]);
	});
});
