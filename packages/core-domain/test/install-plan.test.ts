import { describe, expect, it } from 'vitest';

import {
	installActorOf,
	installedByOf,
	lawUpdateDecision,
	releaseWork,
	sameWait,
	templateAttention,
	type LawUpdateFacts,
} from '../src/templates/install-plan';

import type { AccountsTemplate, TemplateInstall, TemplateWaiting } from '@saha-textile/contracts';

/** How rule sets and templates install (owner-approved 12 Dec 2026, builder RI). */

const at = '2026-12-12T06:00:00.000Z';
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
const install = (code: string, version: number, over: Partial<TemplateInstall> = {}): TemplateInstall => ({
	code,
	version,
	installedAt: at,
	installedBy: null,
	reason: '',
	waiting: null,
	notNow: null,
	...over,
});
const wait = (version: number, over: Partial<TemplateWaiting> = {}): TemplateWaiting => ({
	version,
	documents: 2,
	keptLocked: 1,
	cause: 'documents',
	since: at,
	release: '20261212-090000-abcdef12',
	...over,
});
const notNow = (version: number) => ({ version, at, by: 'usr_ca', reason: '' });

describe('who installed a version', () => {
	it('reads the actor kept, or a person or nobody for an install saved before it was kept', () => {
		const release = { by: 'release', release: 'r1', reason: 'new_rule_set' } as const;
		expect(installActorOf({ actor: release, installedBy: null })).toBe(release);
		expect(installActorOf({ installedBy: 'usr_owner' })).toEqual({ by: 'person', userId: 'usr_owner' });
		expect(installActorOf({ installedBy: null })).toEqual({ by: 'system', reason: 'unrecorded' });
		expect(installedByOf({ by: 'person', userId: 'usr_owner' })).toBe('usr_owner');
		expect(installedByOf(release)).toBeNull();
	});
});

describe('a newer law version at a release', () => {
	const facts = (over: Partial<LawUpdateFacts> = {}): LawUpdateFacts => ({
		mode: 'automatic',
		documents: 0,
		covered: true,
		span: { from: '2027-04-01', to: null },
		today: '2026-12-12',
		...over,
	});

	it('waits whatever it changes when the company always asks', () => {
		expect(lawUpdateDecision(facts({ mode: 'always_ask', span: null }))).toEqual({
			install: false,
			cause: 'always_ask',
		});
	});

	it('waits when it would change documents of open periods', () => {
		expect(lawUpdateDecision(facts({ documents: 3 }))).toEqual({ install: false, cause: 'documents' });
	});

	it('installs when no figure changes, even in a rule set whose readers keep no references', () => {
		expect(lawUpdateDecision(facts({ span: null, covered: false }))).toEqual({
			install: true,
			reason: 'no_figures_change',
		});
	});

	it('waits when it changes days already past and its documents cannot be listed', () => {
		const past = { from: '2025-04-01', to: null };
		expect(lawUpdateDecision(facts({ covered: false, span: past }))).toEqual({ install: false, cause: 'unlisted' });
		expect(lawUpdateDecision(facts({ covered: false, span: { from: '2026-12-12', to: null } }))).toEqual({
			install: false,
			cause: 'unlisted',
		});
		expect(lawUpdateDecision(facts({ covered: true, span: past }))).toEqual({
			install: true,
			reason: 'no_documents',
		});
	});

	it('installs a change of days still to come, listed or not', () => {
		expect(lawUpdateDecision(facts({ covered: false }))).toEqual({ install: true, reason: 'no_documents' });
		expect(lawUpdateDecision(facts())).toEqual({ install: true, reason: 'no_documents' });
	});
});

describe('what a release has to do', () => {
	const library = [
		template('RS-NEW', 'taxRules', [1, 2]),
		template('RS-UPD', 'taxRules', [1, 2, 3]),
		template('RS-SAME', 'taxRules', [1]),
		template('RS-FIRM', 'taxRules', [1], { all: false, kinds: ['partnership'] }),
		template('RS-DRAFT', 'taxRules', []),
		template('CH-COMMON', 'chart', [1, 2]),
		template('RP-PL', 'report', [1]),
	];

	it('installs new law rule sets, weighs newer versions, and leaves charts, reports, drafts and other kinds alone', () => {
		const work = releaseWork(
			library,
			[install('RS-UPD', 1), install('RS-SAME', 1), install('CH-COMMON', 1)],
			'proprietorship',
		);
		expect(work.newRuleSets).toEqual([{ code: 'RS-NEW', version: 2 }]);
		expect(work.updates).toEqual([{ code: 'RS-UPD', installed: 1, version: 3 }]);
		expect(work.staleWaits).toEqual([]);
		expect(work.notNow).toEqual([]);
	});

	it('takes off waiting marks with nothing newer behind them, and raises every "Not now" again', () => {
		const work = releaseWork(
			library,
			[
				install('RS-UPD', 1, { waiting: wait(3), notNow: notNow(3) }),
				install('RS-SAME', 1, { waiting: wait(2) }),
				install('RS-FIRM', 1, { waiting: wait(2) }),
				install('CH-COMMON', 1, { notNow: notNow(2) }),
				install('RS-NEW', 2),
			],
			'proprietorship',
		);
		expect(work.updates).toEqual([{ code: 'RS-UPD', installed: 1, version: 3 }]);
		expect(work.staleWaits).toEqual([
			{ code: 'RS-SAME', version: 2 },
			{ code: 'RS-FIRM', version: 2 },
		]);
		expect(work.notNow).toEqual([
			{ code: 'RS-UPD', version: 3 },
			{ code: 'CH-COMMON', version: 2 },
		]);
	});
});

describe('whether a waiting mark says the same', () => {
	it('compares the version, the figures and the cause, never when it was set', () => {
		expect(sameWait(null, wait(3))).toBe(false);
		expect(sameWait(wait(3), wait(3, { since: '2027-01-01T00:00:00.000Z', release: 'r2' }))).toBe(true);
		expect(sameWait(wait(3), wait(4))).toBe(false);
		expect(sameWait(wait(3), wait(3, { documents: 5 }))).toBe(false);
		expect(sameWait(wait(3), wait(3, { keptLocked: 0 }))).toBe(false);
		expect(sameWait(wait(3), wait(3, { cause: 'always_ask' }))).toBe(false);
	});
});

describe('what the templates need from a person', () => {
	const library = [
		template('RS-WAIT', 'taxRules', [1, 2]),
		template('RS-AVAIL', 'taxRules', [1, 2]),
		template('RS-MISS', 'taxRules', [1]),
		template('RS-OK', 'taxRules', [1]),
		template('CH-COMMON', 'chart', [1, 2]),
		template('CH-PROP', 'chart', [1]),
		template('CH-FIRM', 'chart', [1], { all: false, kinds: ['partnership'] }),
		template('RP-PL', 'report', [1]),
		template('RP-BS', 'report', [1, 2]),
		template('RS-DRAFT', 'taxRules', []),
	];
	const installs = [
		install('RS-WAIT', 1, { waiting: wait(2), notNow: notNow(2) }),
		install('RS-AVAIL', 1, { waiting: wait(1), notNow: notNow(1) }),
		install('RS-OK', 1),
		install('CH-COMMON', 1),
		install('RP-BS', 1),
	];

	it('lists law updates waiting, newer versions to install by hand and templates never installed', () => {
		const rows = templateAttention(library, installs, 'proprietorship', true);
		expect(rows.map((r) => [r.code, r.state, r.installedVersion, r.version])).toEqual([
			['CH-COMMON', 'available', 1, 2],
			['CH-PROP', 'missing', null, 1],
			['RP-BS', 'available', 1, 2],
			['RS-AVAIL', 'available', 1, 2],
			['RS-MISS', 'missing', null, 1],
			['RS-WAIT', 'waiting', 1, 2],
		]);
		const waiting = rows.find((r) => r.code === 'RS-WAIT');
		expect(waiting).toMatchObject({
			name: 'RS-WAIT name',
			kind: 'taxRules',
			validFrom: '2026-02-01',
			publishedAt: '2026-02-01T00:00:00.000Z',
			waiting: wait(2),
			notNow: notNow(2),
		});
		// A mark for an older version counts for nothing.
		expect(rows.find((r) => r.code === 'RS-AVAIL')).toMatchObject({ waiting: null, notNow: null });
	});

	it('names no chart missing before the books are set up', () => {
		const rows = templateAttention(library, installs, 'proprietorship', false);
		expect(rows.some((r) => r.code === 'CH-PROP')).toBe(false);
		expect(rows.some((r) => r.code === 'RS-MISS')).toBe(true);
	});
});
