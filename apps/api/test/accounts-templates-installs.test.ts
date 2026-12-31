import type { AuditLog } from '@saha-textile/contracts';
import { LIMITS_V2, LIMITS_V3 } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { AccountsTemplatesService } from '../src/accounts-templates/accounts-templates.service';
import { RuleUseRegistry } from '../src/accounts-templates/rule-use-registry';

import { installRow, memoryTemplateStores, type InstallInput } from './accounts-templates-memory';
import { refusalsInWords } from './refusals-in-words';

refusalsInWords('at_problem_');

/**
 * How rule sets and templates install (owner-approved 12 Dec 2026, builder RI), in the templates service: who
 * installed each version, every install logged, the first-use safety net never silent, and what a release weighs.
 */

const NOW = new Date('2026-12-12T06:00:00.000Z');
const at = '2026-12-01T06:00:00.000Z';
const RELEASE = '20261212-113000-abcdef12';

function setup(
	installs: InstallInput[] = [],
	options: { admins?: Record<string, unknown> | null; registry?: RuleUseRegistry | null; audit?: boolean } = {},
) {
	const stores = memoryTemplateStores([], installs);
	const audit = { append: vi.fn(async (entry: AuditLog) => entry) };
	const people = options.admins === undefined ? {} : options.admins;
	const admins = people && {
		findById: vi.fn(async (id: string) => {
			const user = people[id];
			if (user instanceof Error) throw user;
			return (user as never) ?? null;
		}),
	};
	const service = new AccountsTemplatesService(
		stores.templates,
		stores.installs,
		{ getProfile: async () => ({ kind: 'proprietorship' }) } as never,
		null,
		options.registry ?? null,
		options.audit === false ? null : audit,
		admins,
	);
	return { service, stores, audit, admins };
}

const row = (code: string, version: number, over: Partial<InstallInput> = {}): InstallInput => ({
	code,
	version,
	installedAt: at,
	installedBy: null,
	...over,
});

describe('who installed each version, in the library (RI)', () => {
	it('names the release, the person (by display name, email or username) and the system', async () => {
		const { service } = setup(
			[
				row('RS-LIMITS', 3, { actor: { by: 'release', release: RELEASE, reason: 'new_rule_set' } }),
				row('CH-COMMON', 1, { installedBy: 'adm_owner', reason: 'Set up the books' }),
				row('CH-PROP', 1, { actor: { by: 'person', userId: 'adm_ca' } }),
				row('RS-RCM', 1, { actor: { by: 'person', userId: 'adm_clerk' } }),
				row('RS-TDS', 2, { actor: { by: 'person', userId: 'adm_gone' } }),
				row('RS-GST', 1, { actor: { by: 'person', userId: 'adm_broken' } }),
				row('RS-DUE', 2, { actor: { by: 'system', reason: 'first_use' } }),
				row('RS-YEARS', 1),
			],
			{
				admins: {
					adm_owner: { displayName: 'Owner' },
					adm_ca: { displayName: '', email: 'ca@example.test' },
					adm_clerk: { username: 'clerk' },
					adm_broken: new Error('read failed'),
				},
			},
		);
		const library = new Map((await service.library()).map((r) => [r.code, r]));
		expect(library.get('RS-LIMITS')).toMatchObject({
			installedAt: at,
			installedBy: { by: 'release', release: RELEASE, reason: 'new_rule_set' },
			installReason: '',
		});
		expect(library.get('CH-COMMON')).toMatchObject({
			installedBy: { by: 'person', userId: 'adm_owner', name: 'Owner' },
			installReason: 'Set up the books',
		});
		expect(library.get('CH-PROP')?.installedBy).toMatchObject({ name: 'ca@example.test' });
		expect(library.get('RS-RCM')?.installedBy).toMatchObject({ name: 'clerk' });
		expect(library.get('RS-TDS')?.installedBy).toMatchObject({ name: null });
		expect(library.get('RS-GST')?.installedBy).toMatchObject({ name: null });
		expect(library.get('RS-DUE')?.installedBy).toEqual({ by: 'system', reason: 'first_use' });
		expect(library.get('RS-YEARS')?.installedBy).toEqual({ by: 'system', reason: 'unrecorded' });
		expect(library.get('RS-STOCK')).toMatchObject({
			installedAt: null,
			installedBy: null,
			installReason: '',
			waiting: null,
			notNow: null,
		});
	});

	it('names nobody without the people store, and shows a waiting mark and a "Not now" only for the newest version', async () => {
		const waiting = {
			version: 3,
			documents: 2,
			keptLocked: 0,
			cause: 'documents' as const,
			since: at,
			release: RELEASE,
		};
		const notNow = { version: 3, at, by: 'adm_ca', reason: '' };
		const { service } = setup(
			[
				row('RS-LIMITS', 2, { installedBy: 'adm_owner', waiting, notNow }),
				row('RS-TDS', 1, { waiting: { ...waiting, version: 1 }, notNow: { ...notNow, version: 1 } }),
			],
			{ admins: null },
		);
		const library = new Map((await service.library()).map((r) => [r.code, r]));
		expect(library.get('RS-LIMITS')).toMatchObject({
			installedBy: { by: 'person', userId: 'adm_owner', name: null },
			waiting,
			notNow,
		});
		expect(library.get('RS-TDS')).toMatchObject({ waiting: null, notNow: null });
		expect((await service.all()).some((t) => t.code === 'RS-LIMITS')).toBe(true);
	});
});

describe('every install logged (RI)', () => {
	it('logs a person’s install with the versions, their reason and what it changed', async () => {
		const { service, audit, stores } = setup([row('RS-LIMITS', 2)]);
		await service.recordInstall(
			{
				code: 'RS-LIMITS',
				version: 3,
				actor: { by: 'person', userId: 'adm_ca' },
				reason: 'CA approved',
				documents: 2,
				keptLocked: 1,
				added: ['Cash limit 1961'],
			},
			NOW,
		);
		expect(stores.installs.rows[0]).toEqual({
			code: 'RS-LIMITS',
			version: 3,
			installedAt: NOW.toISOString(),
			installedBy: 'adm_ca',
			actor: { by: 'person', userId: 'adm_ca' },
			reason: 'CA approved',
			waiting: null,
			notNow: null,
		});
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_ca',
				audience: 'admin',
				action: 'accounts.template.install',
				entityType: 'accounts_template',
				entityId: 'RS-LIMITS',
				retentionTier: 'books',
				diffs: [{ field: 'version', before: '2', after: '3' }],
				metadata: {
					by: 'person',
					decision: 'person',
					note: 'CA approved',
					documents: 2,
					keptLocked: 1,
					added: 'Cash limit 1961',
				},
				createdAt: NOW.toISOString(),
			}),
			undefined,
		);
	});

	it('logs a release’s install and a system one, with the person whose action caused it', async () => {
		const { service, audit } = setup();
		await service.recordInstall(
			{ code: 'RS-GST', version: 1, actor: { by: 'release', release: RELEASE, reason: 'new_rule_set' } },
			NOW,
		);
		await service.recordInstall({
			code: 'RP-SCH3-BS',
			version: 5,
			actor: { by: 'system', reason: 'first_use' },
			causedBy: 'adm_owner',
		});
		expect(audit.append.mock.calls.map(([entry]) => entry)).toEqual([
			expect.objectContaining({
				actorUserId: null,
				audience: 'system',
				diffs: [{ field: 'version', before: null, after: '1' }],
				metadata: {
					by: 'release',
					release: RELEASE,
					decision: 'new_rule_set',
					note: '',
					documents: 0,
					keptLocked: 0,
					added: '',
				},
			}),
			expect.objectContaining({
				actorUserId: 'adm_owner',
				audience: 'system',
				metadata: expect.objectContaining({ by: 'system', decision: 'first_use' }),
			}),
		]);
	});

	it('records a rule set read before any release step as the system’s first use, logged', async () => {
		const { service, audit, stores } = setup();
		expect((await service.installedRuleSet('RS-STOCK'))?.version).toBe(1);
		expect(stores.installs.rows.map((r) => [r.code, r.actor])).toEqual([
			['RS-STOCK', { by: 'system', reason: 'first_use' }],
		]);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				entityId: 'RS-STOCK',
				metadata: expect.objectContaining({ decision: 'first_use' }),
			}),
			undefined,
		);
	});

	it('records the set-up with nobody named as the system’s, the books before templates likewise, and logs nothing without the log', async () => {
		const setUp = setup();
		await setUp.service.installUnlocked(null, NOW);
		expect(setUp.stores.installs.rows.every((r) => r.actor?.by === 'system' && r.actor.reason === 'set_up')).toBe(
			true,
		);
		const old = setup();
		await old.service.recordInstalls([{ code: 'CH-COMMON', version: 1 }], NOW);
		expect(old.stores.installs.rows[0]?.actor).toEqual({ by: 'system', reason: 'books_before_templates' });
		const quiet = setup([], { audit: false });
		await quiet.service.recordInstall({
			code: 'RS-GST',
			version: 1,
			actor: { by: 'system', reason: 'unrecorded' },
		});
		expect(quiet.stores.installs.rows).toHaveLength(1);
	});
});

describe('what a release weighs (RI)', () => {
	it('gives the impact, the law days changed and whether a source reports the set', async () => {
		const registry = new RuleUseRegistry();
		registry.register({ sets: ['RS-LIMITS'], usesOf: async () => [] });
		const { service, stores } = setup([row('RS-LIMITS', 2)], { registry });
		await service.library();
		const limits = stores.templates.rows.find((t) => t.code === 'RS-LIMITS');
		expect(limits?.versions.map((v) => v.version)).toContain(3);
		const weight = await service.weigh('RS-LIMITS', 3);
		expect(weight.covered).toBe(true);
		expect(weight.impact).toMatchObject({ setCode: 'RS-LIMITS', version: 3, documents: [], keptLocked: 0 });
		expect(weight.span?.from).toBeDefined();
		expect(LIMITS_V3.entries.length).toBeGreaterThan(LIMITS_V2.entries.length);
		expect((await setup([row('RS-LIMITS', 2)]).service.weigh('RS-LIMITS', 3)).covered).toBe(false);
	});

	it('knows which sets its sources report', () => {
		const registry = new RuleUseRegistry();
		expect(registry.covers('RS-TDS')).toBe(false);
		registry.register({ sets: ['RS-RCM'], usesOf: async () => [] });
		expect([registry.covers('RS-RCM'), registry.covers('RS-TDS')]).toEqual([true, false]);
		registry.register({ usesOf: async () => [] });
		expect(registry.covers('RS-TDS')).toBe(true);
	});
});

describe('the install rows tests write', () => {
	it('fill in their defaults', () => {
		expect(installRow({ code: 'RS-GST', version: 1, installedAt: at })).toEqual({
			code: 'RS-GST',
			version: 1,
			installedAt: at,
			installedBy: null,
			reason: '',
			waiting: null,
			notNow: null,
		});
	});
});
