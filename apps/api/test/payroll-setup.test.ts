import { ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type {
	AuditLog,
	PayrollRulesVersion,
	SalaryTemplate,
	SalaryTemplateWrite,
	StatePayrollRules,
} from '@saha-textile/contracts';
import { PAYROLL_RULES_2026, PAYROLL_SCHEMES_2026 } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import {
	BUILT_IN_PAYROLL_RULES,
	builtInRulesOn,
	PayrollRulesService,
	rulesOf,
} from '../src/payroll/payroll-rules.service';
import { SettingsLog } from '../src/infra/settings-log';
import { PayrollSetupController } from '../src/payroll/payroll-setup.controller';
import { SalaryTemplatesService } from '../src/payroll/salary-templates.service';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { inSteps, STEP } from './steps';

/** Payroll rules (accounts brief S1), structure templates (S4) and the setup routes. */

const at = '2026-12-01T06:00:00.000Z';
const now = new Date(at);
const refusal = (code: string) => ({ response: { message: code } });
const ca = { userId: 'adm_ca', permissions: ['accounts.lock'] } as never;

/** A later version: ESI's wage limit raised to ₹25,000 from 1 October 2026. */
const version = (from: string, over: Partial<PayrollRulesVersion> = {}): PayrollRulesVersion => ({
	...BUILT_IN_PAYROLL_RULES,
	from,
	esiGrossLimitPaise: 25_000_00,
	id: `prs_${from}`,
	builtIn: false,
	createdBy: 'adm_ca',
	createdAt: at,
	...over,
});
const run = (month: string, status: string) => ({ month, status }) as never;

function rulesBuild(
	options: { stored?: PayrollRulesVersion[]; runs?: unknown[]; insertFails?: unknown; shop?: unknown } = {},
) {
	const store = {
		list: async () => [...(options.stored ?? [])],
		insert: vi.fn(async () => {
			if (options.insertFails !== undefined) throw options.insertFails;
		}),
	};
	const audit = { append: vi.fn(async () => undefined) };
	const service = new PayrollRulesService(
		store as never,
		{ list: async () => options.runs ?? [] } as never,
		audit as never,
		inSteps,
		null,
		null,
		null,
		options.shop === undefined ? null : ({ get: async () => options.shop } as never),
		{ limitOn: async () => 2_500, ruleSetEntries: async () => [] } as never,
		dateRulesOver(),
	);
	return { service, store, audit };
}

describe('payroll rule versions (S1)', () => {
	it('starts from the built-in 2026 rules and schemes, and splits a version into pay rules and schemes', () => {
		expect(BUILT_IN_PAYROLL_RULES).toMatchObject({
			id: 'prs_built_in',
			builtIn: true,
			from: '2026-04-01',
			note: '',
		});
		const split = rulesOf(BUILT_IN_PAYROLL_RULES);
		expect(split.from).toBe('2026-04-01');
		expect(split.pay).toEqual(PAYROLL_RULES_2026);
		expect(split.schemes).toEqual(PAYROLL_SCHEMES_2026);
	});

	it('keeps the built-in professional tax and welfare fund as a State’s set, never a State assumed (owner lock)', () => {
		expect(BUILT_IN_PAYROLL_RULES.states?.map((st) => [st.stateCode, st.ptDueDay, st.lwfMonths])).toEqual([
			['19', 21, [6, 12]],
		]);
		expect(rulesOf(BUILT_IN_PAYROLL_RULES).states.map((st) => st.stateCode)).toEqual(['19']);
	});

	it('reads a version saved before States as its home State’s set, from the shop’s GSTIN, and none without one', async () => {
		const older = version('2026-10-01', { states: [] });
		const at = async (shop: unknown) =>
			(await rulesBuild({ stored: [older], shop }).service.list()).find((v) => v.id === older.id)?.states;
		// Tripura's GSTIN: the older figures are Tripura's set.
		expect((await at({ gstin: '16DBYPS6736R1ZX' }))?.map((st) => [st.stateCode, st.ptDueDay])).toEqual([
			['16', 21],
		]);
		// No GSTIN, an unknown State code, or no shop details store: no State is made up.
		for (const shop of [{ gstin: null }, { gstin: '99XXXXX0000X1ZZ' }, null]) expect(await at(shop)).toEqual([]);
		expect((await rulesBuild({ stored: [older] }).service.list()).at(-1)?.states).toEqual([]);
		// A version's own States stay its own.
		const own = version('2026-11-01');
		expect(
			(await rulesBuild({ stored: [own], shop: { gstin: '16DBYPS6736R1ZX' } }).service.list()).at(-1)?.states,
		).toEqual(BUILT_IN_PAYROLL_RULES.states);
		expect(
			(await rulesBuild({ stored: [older], shop: { gstin: '16DBYPS6736R1ZX' } }).service.forMonth('2026-11'))
				.states,
		).toEqual([expect.objectContaining({ stateCode: '16' })]);
		expect(rulesOf(older, '27').states.map((st) => st.stateCode)).toEqual(['27']);
	});

	it('lists every version oldest first with the built-in one, and uses the one in force on a month’s last day', async () => {
		const { service } = rulesBuild({ stored: [version('2027-04-01'), version('2026-10-01')] });
		expect((await service.list()).map((v) => v.id)).toEqual([
			'prs_built_in',
			// The PF wage ceiling of 17 September 2026 (`PF_WAGE_CEILINGS`).
			'prs_built_in_2026-09-17',
			'prs_2026-10-01',
			'prs_2027-04-01',
		]);
		expect((await service.forMonth('2026-08')).from).toBe('2026-04-01');
		expect((await service.forMonth('2026-09')).from).toBe('2026-09-17');
		expect((await service.forMonth('2026-10')).pay.esiGrossLimitPaise).toBe(25_000_00);
		expect((await service.forMonth('2027-05')).from).toBe('2027-04-01');
		// Before the built-in version began: the built-in rules as they stood then (audit V-07).
		expect((await service.forMonth('2025-11')).from).toBe('2025-11-21');
	});

	it('never lets the built-in rules take over from the company’s own earlier version (audit R-03)', async () => {
		const own = version('2025-04-01', { states: [{ stateCode: '19', leave: [{ key: 'casual' }] } as never] });
		const { service } = rulesBuild({ stored: [version('2026-06-01'), own] });
		expect((await service.list()).map((v) => v.id)).toEqual(['prs_2025-04-01', 'prs_2026-06-01']);
		expect((await service.forMonth('2026-05')).from).toBe('2025-04-01');
		expect((await service.forMonth('2026-06')).from).toBe('2026-06-01');
		// A first version after the built-in one's date leaves the built-in one in force until then.
		const later = rulesBuild({ stored: [version('2026-06-01')] }).service;
		expect((await later.list()).map((v) => v.id)).toEqual(['prs_built_in', 'prs_2026-06-01']);
		expect((await later.forMonth('2026-05')).from).toBe('2026-04-01');
	});

	it('dates the built-in rules for months before 1 Apr 2026: Bonus Act until 20 Nov 2025, Code on Wages after (V-07)', async () => {
		const { service } = rulesBuild();
		const august = await service.forMonth('2025-08');
		expect(august.from).toBe('2025-04-01');
		expect(august.bonus).toMatchObject({ law: 'bonus_act', wageBasis: 'basic_da' });
		expect(august.pay).toEqual({ ...PAYROLL_RULES_2026, from: '2025-04-01' });
		const december = await service.forMonth('2025-12');
		expect(december.from).toBe('2025-11-21');
		expect(december.bonus).toMatchObject({ law: 'code_on_wages', wageBasis: 'code' });
		expect((await service.forMonth('2026-04')).from).toBe('2026-04-01');
		expect(builtInRulesOn('2026-05-01')).toBe(BUILT_IN_PAYROLL_RULES);
		expect(builtInRulesOn('2025-11-20').id).toBe('prs_built_in_2025-04-01');
	});

	it('adds a version after the last month already approved, logging who added it', async () => {
		const { service, store, audit } = rulesBuild({ runs: [run('2026-10', 'posted'), run('2026-11', 'draft')] });
		const { id: _id, builtIn: _b, createdBy: _c, createdAt: _a, ...write } = version('2026-11-01');
		const added = await service.add(write, ca, now);
		expect(added).toMatchObject({ id: 'prs_2026-11-01', builtIn: false, createdBy: 'adm_ca', createdAt: at });
		expect(store.insert).toHaveBeenCalledWith(added, STEP);
		expect(audit.append).toHaveBeenCalledWith(
			expect.objectContaining({
				actorUserId: 'adm_ca',
				action: 'payroll.rules.add',
				entityType: 'payrollRules',
				entityId: 'prs_2026-11-01',
				retentionTier: 'financial_security',
				metadata: { from: '2026-11-01' },
				createdAt: at,
			}),
			STEP,
		);
		expect((await service.add(write, undefined)).createdBy).toBeNull();
	});

	it('refuses a version starting in or before an approved month, a day already taken, and passes on other failures', async () => {
		const { id: _id, builtIn: _b, createdBy: _c, createdAt: _a, ...write } = version('2026-10-31');
		// A draft month holds nothing back; the last approved one does, whatever the order they come in.
		const runs = [run('2026-10', 'approved'), run('2026-09', 'paid'), run('2026-11', 'draft')];
		expect(await refusedDay(rulesBuild({ runs }).service.add(write, ca))).toEqual({
			code: 'payroll_rules_before_approved',
			path: 'from',
			field: 'payrollRules.from',
			sent: '2026-10-31',
			first: '2026-11-01',
			last: undefined,
		});
		expect(await refusedDay(rulesBuild({ runs }).service.add({ ...write, from: '2026-11-01' }, ca))).toBe('taken');
		expect(
			await refusedDay(
				rulesBuild({ runs: [run('2026-11', 'draft')] }).service.add({ ...write, from: '2017-04-01' }, ca),
			),
		).toBe('taken');
		const taken = rulesBuild({ insertFails: new Error('payroll_rules_from_taken') }).service.add(write, ca);
		await expect(taken).rejects.toBeInstanceOf(ConflictException);
		await expect(taken).rejects.toMatchObject(refusal('payroll_rules_from_taken'));
		const diskFull = new Error('disk full');
		await expect(rulesBuild({ insertFails: diskFull }).service.add(write, ca)).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(rulesBuild({ insertFails: odd }).service.add(write, ca)).rejects.toBe(odd);
	});

	describe('the days inside a version (date rules)', () => {
		const [bengal] = BUILT_IN_PAYROLL_RULES.states as StatePayrollRules[];
		/** A version from 1 Nov 2026 with a State's holidays and wage notices; the other State's come second. */
		const from = '2026-11-01';
		const state = (days: string[], notices: string[] = [], stateCode = '19') =>
			({
				...bengal,
				stateCode,
				holidays: days.map((day) => ({ day, name: 'Holiday', locationId: null })),
				minimumWages: notices.map((day) => ({ from: day, levels: { skilled: 1_270_500 } })),
			}) as StatePayrollRules;
		const adding = (states: StatePayrollRules[], stored: PayrollRulesVersion[] = []) => {
			const { id: _id, builtIn: _b, createdBy: _c, createdAt: _a, ...write } = version(from, { states });
			const { service, store } = rulesBuild({ stored });
			return refusedDay(service.add(write, ca, now)).then((refused) => {
				expect(store.insert).toHaveBeenCalledTimes(refused === 'taken' ? 1 : 0);
				return refused;
			});
		};

		it('a holiday lies from the version’s first day to the end of next year: in December the whole list is entered', async () => {
			expect(await adding([state(['2026-12-25', '2027-01-26', '2027-12-25', '2027-12-31'])])).toBe('taken');
			// Independence Day typed as 2062.
			expect(await adding([state(['2026-12-25']), state(['2026-11-14', '2062-08-15'], [], '27')])).toEqual({
				code: 'date_beyond_next_year',
				path: 'states.1.holidays.1.day',
				field: 'payrollRules.holiday',
				sent: '2062-08-15',
				first: '2026-11-01',
				last: '2027-12-31',
			});
			expect(await adding([state(['2026-10-31'])])).toMatchObject({
				code: 'date_before_event',
				path: 'states.0.holidays.0.day',
				first: '2026-11-01',
			});
		});

		it('a holiday another version already has for the State stays in the copy, whatever its day', async () => {
			const before = version('2026-04-01', { states: [state(['2026-08-15', '2062-08-15'])] });
			expect(await adding([state(['2026-08-15', '2062-08-15', '2026-12-25'])], [before])).toBe('taken');
			// For another State it is a new day.
			expect(await adding([state([]), state(['2026-08-15'], [], '27')], [before])).toMatchObject({
				path: 'states.1.holidays.0.day',
				sent: '2026-08-15',
			});
			// One from before States kept holidays has none.
			const { holidays: _none, ...older } = state([]);
			expect(await adding([older as StatePayrollRules], [version('2026-04-01', { states: [older] })])).toBe(
				'taken',
			);
		});

		it('a wage notice may be of any day, and the rule is asked once for each day', async () => {
			const check = vi.fn(async (..._asked: unknown[]) => null);
			const {
				id: _id,
				builtIn: _b,
				createdBy: _c,
				createdAt: _a,
				...write
			} = version(from, {
				states: [
					state(['2026-12-25', '2026-12-25'], ['2019-10-01', '2028-10-01']),
					state([], ['2019-10-01'], '27'),
				],
			});
			await new PayrollRulesService(
				{ list: async () => [], insert: async () => undefined } as never,
				{ list: async () => [] } as never,
				{ append: async () => undefined } as never,
				inSteps,
				null,
				null,
				null,
				null,
				{ limitOn: async () => 2_500, ruleSetEntries: async () => [] } as never,
				{ check } as never,
			).add(write, ca, now);
			expect(check.mock.calls.map(([field, day, how]) => [field, day, (how as { path?: string }).path])).toEqual([
				['payrollRules.from', from, undefined],
				['payrollRules.holiday', '2026-12-25', 'states.0.holidays.0.day'],
				['payrollRules.wagesFrom', '2019-10-01', 'states.0.minimumWages.0.from'],
				['payrollRules.wagesFrom', '2028-10-01', 'states.0.minimumWages.1.from'],
			]);
			expect(await adding([state([], ['2019-10-01', '2028-10-01'])])).toBe('taken');
		});
	});
});

describe('salary structure templates (S4)', () => {
	const components = [
		{ head: 'basic', how: 'percent', value: 40 },
		{ head: 'da', how: 'percent', value: 5 },
		{ head: 'hra', how: 'percent', value: 20 },
		{ head: 'conveyance', how: 'fixed', value: 1_600 },
		{ head: 'special', how: 'rest', value: 0 },
	] as SalaryTemplateWrite['components'];
	const template = (over: Partial<SalaryTemplate> = {}): SalaryTemplate => ({
		name: 'Shop staff',
		examplePayINR: 20_000,
		components,
		id: 'sst_1',
		createdAt: at,
		updatedAt: at,
		version: 2,
		...over,
	});
	const templatesBuild = (options: { saveFails?: unknown } = {}) => {
		const rows = new Map([['sst_1', template()]]);
		const store = {
			list: async () => [...rows.values()],
			get: async (id: string) => rows.get(id) ?? null,
			insert: vi.fn(async (t: SalaryTemplate) => void rows.set(t.id, t)),
			save: vi.fn(async (t: SalaryTemplate, expectedVersion: number) => {
				if (options.saveFails !== undefined) throw options.saveFails;
				if (rows.get(t.id)?.version !== expectedVersion) throw new Error('salary_template_changed');
				return { ...t, version: expectedVersion + 1 };
			}),
		};
		const append = vi.fn(async (line: AuditLog) => line);
		const rules = { forMonth: vi.fn() } as never;
		const log = new SettingsLog(inSteps, { append });
		return { service: new SalaryTemplatesService(store as never, rules, null, inSteps, log), store, append };
	};

	it('previews ₹20,000 on the template: the fixed amount typed in rupees, the rest taking what is left', () => {
		expect(templatesBuild().service.preview(components, 20_000)).toEqual({
			structure: { basic: 8_000, da: 1_000, hra: 4_000, conveyance: 1_600, special: 5_400, other: 0 },
			lines: [
				{ head: 'basic', inr: 8_000, treatment: 'yes' },
				{ head: 'da', inr: 1_000, treatment: 'yes' },
				{ head: 'hra', inr: 4_000, treatment: 'excluded' },
				{ head: 'conveyance', inr: 1_600, treatment: 'over_half' },
				{ head: 'special', inr: 5_400, treatment: 'over_half' },
			],
			totalINR: 20_000,
			basicSharePct: 45,
			shortfallINR: 1_000,
		});
		// Nothing to pay and nothing fixed: no basic share either.
		const percentsOnly = components.filter((c) => c.how !== 'fixed');
		expect(templatesBuild().service.preview(percentsOnly, 0)).toMatchObject({ totalINR: 0, basicSharePct: 0 });
	});

	it('lists, adds and changes templates over the version read', async () => {
		const { service, store, append } = templatesBuild();
		expect((await service.list()).map((t) => t.id)).toEqual(['sst_1']);
		const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ...write } = template();
		const added = await service.create({ ...write, name: 'Office staff' }, ca, now);
		expect(added).toMatchObject({ name: 'Office staff', createdAt: at, updatedAt: at, version: 0 });
		expect(added.id).toMatch(/^sst_/);
		expect(store.insert).toHaveBeenCalledWith(added, STEP);
		expect((await service.create(write)).name).toBe('Shop staff');
		// The second answer to the save that made it.
		expect((await service.one('sst_1')).id).toBe('sst_1');
		await expect(service.one('sst_gone')).rejects.toMatchObject({ status: 404 });
		expect(await service.update('sst_1', { ...write, name: 'Counter staff', version: 2 }, ca, now)).toMatchObject({
			name: 'Counter staff',
			updatedAt: at,
			version: 3,
		});
		// Each with its line: who, what it is called, and what changed.
		expect(append.mock.calls.map(([line]) => line)).toMatchObject([
			{
				action: 'payroll.structure.add',
				actorUserId: 'adm_ca',
				entityId: added.id,
				metadata: { name: 'Office staff' },
			},
			{ action: 'payroll.structure.add', actorUserId: null, metadata: { name: 'Shop staff' } },
			{
				action: 'payroll.structure.change',
				entityType: 'salaryTemplate',
				entityId: 'sst_1',
				metadata: { name: 'Counter staff' },
				diffs: [{ field: 'name', before: 'Shop staff', after: 'Counter staff' }],
			},
		]);
		expect(append.mock.calls[0]?.[0].diffs).toContainEqual({ field: 'name', before: null, after: 'Office staff' });
		const stale = service.update('sst_1', { ...write, version: 1 });
		await expect(stale).rejects.toBeInstanceOf(ConflictException);
		await expect(stale).rejects.toMatchObject(refusal('salary_template_changed'));
		const missing = service.update('sst_9', { ...write, version: 0 });
		await expect(missing).rejects.toBeInstanceOf(NotFoundException);
		await expect(missing).rejects.toMatchObject(refusal('salary_template_not_found'));
	});

	it('passes on any other failure to save a change', async () => {
		const { id: _id, createdAt: _c, updatedAt: _u, version: _v, ...write } = template();
		const diskFull = new Error('disk full');
		await expect(
			templatesBuild({ saveFails: diskFull }).service.update('sst_1', { ...write, version: 2 }),
		).rejects.toBe(diskFull);
		const odd = { code: 'not an error' };
		await expect(templatesBuild({ saveFails: odd }).service.update('sst_1', { ...write, version: 2 })).rejects.toBe(
			odd,
		);
	});
});

describe('the payroll setup routes', () => {
	it('hand each call to its service with its permission', () => {
		const proxyOf = (label: string) =>
			new Proxy(
				{},
				{
					get:
						(_t, name: string) =>
						(...args: unknown[]) => [label, name, ...args],
				},
			);
		const c = new PayrollSetupController(
			proxyOf('rules') as never,
			proxyOf('templates') as never,
			proxyOf('returns') as never,
			proxyOf('advances') as never,
		);
		const rules = { from: '2026-11-01' } as never;
		const preview = { components: [], payINR: 20_000, ctc: false };
		const structure = { name: 'Shop staff' } as never;
		const change = { name: 'Shop staff', version: 1 } as never;
		const filing = { filedOn: '2026-12-14', reference: 'TRRN-1', stateCode: null };
		const give = { amountINR: 5_000 } as never;
		const undoing = { reason: 'Entered twice' };
		const over = { amountINR: 600 } as never;
		const settle = { how: 'written_off' } as never;
		expect([
			c.listRules(),
			c.addRules(rules, ca),
			c.addRules(rules),
			c.schemes('2026-11'),
			c.structures(),
			c.preview(preview),
			c.createStructure(structure, ca),
			c.updateStructure('sst_1', change, ca),
			c.payslip('2026-11', 'emp_1'),
			c.statutory(),
			c.statutoryFile('pf', '2026-11', null),
			c.markFiled('pf', '2026-11', filing, ca),
			c.markFiled('pf', '2026-11', filing),
			c.listAdvances(),
			c.advance('emp_1'),
			c.giveAdvance('emp_1', give, ca),
			c.giveAdvance('emp_1', give),
			c.undoAdvance('emp_1', 'adv_1', undoing, ca),
			c.overpayments(),
			c.recordOverpayment('2027-04', 'emp_1', over, ca),
			c.settleOverpayment('emp_1', settle),
		]).toEqual([
			['rules', 'list'],
			['rules', 'add', rules, ca],
			['rules', 'add', rules, undefined],
			['returns', 'schemes', '2026-11'],
			['templates', 'list'],
			['templates', 'preview', [], 20_000],
			['templates', 'create', structure, ca],
			['templates', 'update', 'sst_1', change, ca],
			['returns', 'payslip', '2026-11', 'emp_1'],
			['returns', 'returns'],
			['returns', 'file', 'pf', '2026-11', null],
			['returns', 'markFiled', 'pf', '2026-11', filing, ca],
			['returns', 'markFiled', 'pf', '2026-11', filing, undefined],
			['advances', 'list'],
			['advances', 'schedule', 'emp_1'],
			['advances', 'give', 'emp_1', give, ca],
			['advances', 'give', 'emp_1', give, undefined],
			['advances', 'undo', 'emp_1', 'adv_1', undoing, ca],
			['advances', 'overpayments'],
			['advances', 'recordOverpayment', '2027-04', 'emp_1', over, ca],
			['advances', 'settleOverpayment', 'emp_1', settle, undefined],
		]);
		const routes = [
			'listRules',
			'addRules',
			'schemes',
			'structures',
			'preview',
			'createStructure',
			'updateStructure',
			'payslip',
			'statutory',
			'statutoryFile',
			'markFiled',
			'listAdvances',
			'advance',
			'giveAdvance',
			'undoAdvance',
			'overpayments',
			'recordOverpayment',
			'settleOverpayment',
		] as const;
		const perm = (m: (typeof routes)[number]) =>
			new Reflector().get(PERMISSIONS_KEY, PayrollSetupController.prototype[m]);
		expect(Object.fromEntries(routes.map((route) => [route, perm(route)[0]]))).toEqual({
			listRules: 'payroll.index',
			addRules: 'accounts.lock',
			schemes: 'payroll.index',
			structures: 'payroll.index',
			preview: 'payroll.index',
			createStructure: 'payroll.edit',
			updateStructure: 'payroll.edit',
			payslip: 'payroll.index',
			statutory: 'payroll.index',
			statutoryFile: 'payroll.index',
			markFiled: 'payroll.post',
			listAdvances: 'payroll.index',
			advance: 'payroll.index',
			giveAdvance: 'payroll.post',
			undoAdvance: 'payroll.post',
			overpayments: 'payroll.index',
			recordOverpayment: 'payroll.post',
			settleOverpayment: 'payroll.post',
		});
	});
});
