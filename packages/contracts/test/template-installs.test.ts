import { describe, expect, it } from 'vitest';

import * as contracts from '../src/index';
import {
	InstallActor,
	InstallActorView,
	ReleaseId,
	TemplateAttention,
	TemplateInstall,
	TemplateInstallWrite,
	TemplateNotNowWrite,
	TemplateUpdate,
} from '../src/accounts-templates';
import { LawUpdateSettings, LawUpdateSettingsSave } from '../src/company';

/** How rule sets and templates install (owner-approved 12 Dec 2026, builder RI). */

const at = '2026-12-12T06:00:00.000Z';
const release = '20261212-113000-abcdef12';

describe('who installed a version', () => {
	it('is a release, a person or the system, each with its own fields', () => {
		expect(InstallActor.parse({ by: 'release', release, reason: 'no_documents' })).toEqual({
			by: 'release',
			release,
			reason: 'no_documents',
		});
		expect(InstallActor.parse({ by: 'person', userId: 'adm_ca' })).toEqual({ by: 'person', userId: 'adm_ca' });
		expect(InstallActor.parse({ by: 'system', reason: 'first_use' }).by).toBe('system');
		expect(InstallActor.safeParse({ by: 'release', release, reason: 'first_use' }).success).toBe(false);
		expect(InstallActor.safeParse({ by: 'robot' }).success).toBe(false);
		expect(InstallActorView.parse({ by: 'person', userId: 'adm_ca', name: null })).toMatchObject({ name: null });
		expect(InstallActorView.safeParse({ by: 'person', userId: 'adm_ca' }).success).toBe(false);
	});

	it('names a release only by letters, digits, dots, dashes and underscores', () => {
		expect(ReleaseId.parse('local-20261212-060000')).toBe('local-20261212-060000');
		expect(ReleaseId.safeParse('bad id').success).toBe(false);
		expect(ReleaseId.safeParse('').success).toBe(false);
		expect(ReleaseId.safeParse('x'.repeat(81)).success).toBe(false);
	});
});

describe('an install row', () => {
	it('reads one saved before 12 Dec 2026 with no actor, reason, waiting mark or "Not now"', () => {
		expect(TemplateInstall.parse({ code: 'RS-GST', version: 1, installedAt: at })).toEqual({
			code: 'RS-GST',
			version: 1,
			installedAt: at,
			installedBy: null,
			reason: '',
			waiting: null,
			notNow: null,
		});
	});

	it('keeps a waiting law update with its figures and cause, and a "Not now"', () => {
		const waiting = { version: 2, documents: 3, keptLocked: 1, cause: 'unlisted', since: at, release };
		const notNow = { version: 2, at, by: null };
		expect(TemplateInstall.parse({ code: 'RS-GST', version: 1, installedAt: at, waiting, notNow })).toMatchObject({
			waiting,
			notNow: { ...notNow, reason: '' },
		});
		expect(
			TemplateInstall.safeParse({
				code: 'RS-GST',
				version: 1,
				installedAt: at,
				waiting: { ...waiting, cause: 'later' },
			}).success,
		).toBe(false);
	});
});

describe('what a person sends', () => {
	it('installs or puts off the version seen, with a reason of at most 500 letters', () => {
		expect(TemplateInstallWrite.parse({ version: 3 })).toEqual({ version: 3, reason: '' });
		expect(TemplateNotNowWrite.parse({ version: 3, reason: ' After the CA reads it ' })).toEqual({
			version: 3,
			reason: 'After the CA reads it',
		});
		expect(TemplateNotNowWrite.safeParse({ version: 3, reason: 'x'.repeat(501) }).success).toBe(false);
	});

	it('chooses automatic or always ask for law updates, automatic until saved', () => {
		expect(LawUpdateSettings.parse({})).toEqual({
			lawUpdates: 'automatic',
			revision: 0,
			updatedAt: null,
			updatedBy: null,
		});
		expect(LawUpdateSettingsSave.parse({ lawUpdates: 'always_ask', expectedUpdatedAt: null }).lawUpdates).toBe(
			'always_ask',
		);
		expect(LawUpdateSettingsSave.safeParse({ lawUpdates: 'sometimes', expectedUpdatedAt: null }).success).toBe(
			false,
		);
	});
});

describe('what the API answers', () => {
	it('shows a never-installed template’s first version, with its impact', () => {
		const update = TemplateUpdate.parse({
			code: 'RS-GST',
			name: 'GST law values',
			kind: 'taxRules',
			installedVersion: null,
			version: 1,
			validFrom: '2026-12-12',
			changes: { added: ['GST rate 18%'], removed: [], renamed: [] },
			kept: [],
			impact: { setCode: 'RS-GST', version: 1, documents: [], keptLocked: 0, listed: false },
			waiting: null,
			notNow: null,
		});
		expect(update.installedVersion).toBeNull();
		expect(update.changes.changed).toEqual([]);
	});

	it('counts what needs a person, reachable from the index', () => {
		expect(contracts.TemplateAttention).toBe(TemplateAttention);
		expect(TemplateAttention.parse({ rows: [], waiting: 0, available: 0, missing: 0 }).rows).toEqual([]);
		expect(
			TemplateAttention.safeParse({
				rows: [
					{
						code: 'CH-PROP',
						name: 'Proprietor',
						kind: 'chart',
						state: 'later',
						installedVersion: null,
						version: 1,
						validFrom: '2026-04-01',
						publishedAt: at,
						waiting: null,
						notNow: null,
					},
				],
				waiting: 0,
				available: 0,
				missing: 1,
			}).success,
		).toBe(false);
	});
});
