import type { AccountsTemplate, ChartTemplateContent, TaxRuleSetContent } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';
import { TemplateUpdatesController, TemplateUpdatesService } from '../src/ledger/template-updates';

/** Template updates (accounts templates plan AT7): Update available, what is kept, Install. */

const group = (key: string, parentKey: string | null = null, name = key) => ({
	key,
	name,
	parentKey,
	nature: 'expense' as const,
	tradingAccount: false,
	roles: [],
});
const tledger = (key: string, groupKey: string, name = key) => ({
	key,
	name,
	groupKey,
	handPosting: true,
	roles: [],
	ruleSetCode: null,
	source: '',
});
const v = (version: number, content: unknown, validFrom = `2026-0${version}-01`) =>
	({ version, validFrom, content }) as AccountsTemplate['versions'][number];
const v1: ChartTemplateContent = {
	kind: 'chart',
	groups: [group('indirect_expenses', null, 'Indirect expenses')],
	ledgers: [tledger('rent', 'indirect_expenses', 'Rent')],
};
const v2: ChartTemplateContent = {
	kind: 'chart',
	groups: [
		...v1.groups,
		group('legal_and_professional', 'professional_heads'),
		group('professional_heads', 'indirect_expenses'),
		group('direct_expenses'),
	],
	ledgers: [
		...v1.ledgers,
		tledger('legal_fees', 'legal_and_professional', 'Legal and professional fees'),
		tledger('freight_inward', 'direct_expenses', 'Freight inward'),
	],
};
const common = {
	code: 'CH-COMMON',
	name: 'Shared chart',
	kind: 'chart',
	versions: [v(1, v1), v(2, v2)],
} as AccountsTemplate;
const rcm = {
	code: 'RS-RCM',
	name: 'Reverse-charge list',
	kind: 'taxRules',
	versions: [
		v(1, { kind: 'taxRules', entries: [] }),
		v(2, {
			kind: 'taxRules',
			entries: [{ key: 'shop_rent', name: 'Shop rent', expenseRole: 'rent' }],
		} as unknown as TaxRuleSetContent),
	],
} as AccountsTemplate;
const books = {
	groups: [
		{
			id: 'grp_indirect_expenses',
			systemKey: 'indirect_expenses',
			name: 'Overheads',
			parentId: null,
			nature: 'expense',
			roles: [],
		},
	],
	ledgers: [
		{
			id: 'led_rent',
			systemKey: 'rent',
			name: 'Rent',
			groupId: 'grp_indirect_expenses',
			nature: 'expense',
			roles: ['none'],
		},
		{
			id: 'led_own',
			systemKey: null,
			name: 'Shop rent (Barasat)',
			groupId: 'grp_indirect_expenses',
			nature: 'expense',
			roles: ['rent'],
		},
	],
};

/** The step an install is saved in. */
const STEP = { session: 'install' };

interface Row {
	updateAvailable: boolean;
	installedVersion: number | null;
	latestVersion?: number | null;
	locked?: boolean;
	waiting?: unknown;
	notNow?: unknown;
}

function setup(template: AccountsTemplate, row: Row, options: { booksSetUp?: boolean } = {}) {
	const saved = { groups: [] as unknown[], ledgers: [] as unknown[], contexts: new Set<unknown>() };
	const impact = { setCode: template.code, version: 2, documents: [{ documentId: 'doc_1' }], keptLocked: 3 };
	const templates = {
		get: async () => template,
		library: async () => [
			{ code: template.code, latestVersion: 2, locked: false, waiting: null, notNow: null, ...row },
		],
		startingChart: async () => ({ chart: v2, picks: [] }),
		booksSetUp: async () => options.booksSetUp ?? true,
		ruleImpact: vi.fn(async () => impact),
		recordInstall: vi.fn(async () => undefined),
	};
	const ledger = Object.assign(new (LedgerService as unknown as new () => LedgerService)(), {
		books: {
			seedChart: async () => false,
			chart: async () => books,
			chartIn: async () => books,
			saveGroup: async (g: unknown, context: unknown) => void (saved.groups.push(g), saved.contexts.add(context)),
			addLedgers: async (l: unknown[], context: unknown) =>
				void (saved.ledgers.push(...l), saved.contexts.add(context)),
		},
		templates,
	});
	const service = new TemplateUpdatesService(
		ledger,
		templates as never,
		{
			withTransaction: (work: (context: object) => Promise<unknown>) => work(STEP),
		} as never,
	);
	return { service, templates, saved, impact };
}

describe('Update available (AT7)', () => {
	it('says what a newer chart changes and which of the company’s own changes are kept', async () => {
		const { service } = setup(common, { updateAvailable: true, installedVersion: 1 });
		const update = await service.update('CH-COMMON');
		expect(update).toMatchObject({
			code: 'CH-COMMON',
			installedVersion: 1,
			version: 2,
			validFrom: '2026-02-01',
			impact: null,
			waiting: null,
			notNow: null,
		});
		expect(update.changes.added).toEqual([
			'legal_and_professional',
			'professional_heads',
			'direct_expenses',
			'Legal and professional fees',
			'Freight inward',
		]);
		expect(update.kept).toEqual([
			{ kind: 'name', label: 'Indirect expenses', ours: 'Overheads', theirs: 'Indirect expenses' },
			{ kind: 'role', label: 'Rent', ours: 'Shop rent (Barasat)', theirs: 'Rent' },
		]);
	});

	it('names a rule set entry whose expense goes to the company’s own ledger, even with the installed version gone', async () => {
		const { service } = setup(
			{ ...rcm, versions: [rcm.versions[1]!, v(3, rcm.versions[1]!.content)] },
			{
				updateAvailable: true,
				installedVersion: 1,
			},
		);
		const update = await service.update('RS-RCM');
		expect(update.changes.added).toEqual(['Shop rent']);
		expect(update.kept).toEqual([
			{ kind: 'role', label: 'Shop rent', ours: 'Shop rent (Barasat)', theirs: 'Rent' },
		]);
	});

	it('shows a rule set’s documents of open periods before Install, with what the release recorded (RI)', async () => {
		const waiting = { version: 2, documents: 1, keptLocked: 3, cause: 'documents' };
		const notNow = { version: 2, at: '2026-12-12T06:00:00.000Z', by: 'adm_ca', reason: '' };
		const { service, templates, impact } = setup(rcm, {
			updateAvailable: true,
			installedVersion: 1,
			waiting,
			notNow,
		});
		const update = await service.update('RS-RCM');
		expect(update).toMatchObject({ impact, waiting, notNow, installedVersion: 1, version: 2 });
		expect(templates.ruleImpact).toHaveBeenCalledWith('RS-RCM', 2);
	});

	it('offers the first version of a template the kind opens that was never installed (RI)', async () => {
		const update = await setup(rcm, { updateAvailable: false, installedVersion: null }).service.update('RS-RCM');
		expect(update).toMatchObject({ installedVersion: null, version: 2 });
		expect(update.changes.added).toEqual(['Shop rent']);
		const chart = await setup(common, { updateAvailable: false, installedVersion: null }).service.update(
			'CH-COMMON',
		);
		expect(chart.installedVersion).toBeNull();
	});

	it('refuses when nothing newer waits, another kind’s template, a draft only, and a chart before the books (RI)', async () => {
		const refused = (code: string) => ({ response: { issues: [{ code }] } });
		await expect(
			setup(common, { updateAvailable: false, installedVersion: 2 }).service.update('CH-COMMON'),
		).rejects.toMatchObject(refused('template_no_update'));
		await expect(
			setup(common, { updateAvailable: false, installedVersion: null, locked: true }).service.update('CH-COMMON'),
		).rejects.toMatchObject(refused('template_not_this_kind'));
		await expect(
			setup(common, { updateAvailable: false, installedVersion: null, latestVersion: null }).service.update(
				'CH-COMMON',
			),
		).rejects.toMatchObject(refused('template_no_update'));
		await expect(
			setup(common, { updateAvailable: false, installedVersion: null }, { booksSetUp: false }).service.update(
				'CH-COMMON',
			),
		).rejects.toMatchObject(refused('books_not_set_up'));
	});
});

describe('Install (AT7)', () => {
	it('adds only what the books lack, and records the version with the person and their reason', async () => {
		const { service, templates, saved } = setup(common, { updateAvailable: true, installedVersion: 1 });
		const now = new Date('2026-11-24T06:30:00.000Z');
		const library = await service.install(
			'CH-COMMON',
			{ version: 2, reason: 'New expense heads' },
			{ userId: 'adm_owner' } as never,
			now,
		);
		expect(library).toMatchObject([{ code: 'CH-COMMON', updateAvailable: true, installedVersion: 1 }]);
		expect(
			saved.groups.map((g) => [(g as { id: string }).id, (g as { parentId: string | null }).parentId]),
		).toEqual([
			['grp_legal_and_professional', 'grp_professional_heads'],
			['grp_professional_heads', 'grp_indirect_expenses'],
			['grp_direct_expenses', null],
		]);
		expect(saved.ledgers).toMatchObject([
			{ id: 'led_legal_fees', groupId: 'grp_legal_and_professional', nature: 'expense' },
			{ id: 'led_freight_inward', groupId: 'grp_direct_expenses' },
		]);
		expect(templates.recordInstall).toHaveBeenCalledWith(
			{
				code: 'CH-COMMON',
				version: 2,
				actor: { by: 'person', userId: 'adm_owner' },
				reason: 'New expense heads',
				documents: 0,
				keptLocked: 0,
				added: [
					'legal_and_professional',
					'professional_heads',
					'direct_expenses',
					'Legal and professional fees',
					'Freight inward',
				],
			},
			now,
			STEP,
		);
		// What it adds to the books is saved in the step that records it: both, or neither.
		expect([...saved.contexts]).toEqual([STEP]);
		expect(templates.ruleImpact).not.toHaveBeenCalled();
	});

	it('records a rule set without touching the books, with its impact figures, and refuses a version other than the one shown', async () => {
		const { service, templates, saved } = setup(rcm, { updateAvailable: true, installedVersion: 1 });
		await expect(service.install('RS-RCM', { version: 3, reason: '' }, undefined)).rejects.toMatchObject({
			response: { issues: [{ code: 'template_update_changed' }] },
		});
		await service.install('RS-RCM', { version: 2, reason: '' }, undefined);
		expect(saved.groups).toEqual([]);
		expect(templates.recordInstall).toHaveBeenCalledWith(
			expect.objectContaining({
				code: 'RS-RCM',
				version: 2,
				actor: { by: 'system', reason: 'unrecorded' },
				documents: 1,
				keptLocked: 3,
				added: [],
			}),
			expect.any(Date),
			STEP,
		);
	});

	it('answers on its routes', async () => {
		const updates = { update: vi.fn(async () => ({})), install: vi.fn(async () => []) };
		const controller = new TemplateUpdatesController(updates as never);
		await controller.update('RS-RCM');
		await controller.install('RS-RCM', { version: 2, reason: '' }, undefined);
		expect(updates.update).toHaveBeenCalledWith('RS-RCM');
		expect(updates.install).toHaveBeenCalledWith('RS-RCM', { version: 2, reason: '' }, undefined);
	});
});
