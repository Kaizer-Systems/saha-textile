import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
	WageNoticeWrite,
	type Employee,
	type PayrollRulesVersion,
	type StatePayrollRules,
	type WageNotice,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { BUILT_IN_PAYROLL_RULES, PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { SalaryRevisionsService } from '../src/payroll/salary-revisions';
import { WageNoticesController, WageNoticesService } from '../src/payroll/wage-notices';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/**
 * The brief's own example (answered 26 Dec 2026): a notice of 20 Feb 2027 raises the least pay from ₹10,000 to ₹10,400
 * from 1 January, January is already paid, and one person is below it: ₹400 for January, with February's pay.
 */
const now = new Date('2027-02-22T06:00:00.000Z');
const boss = { userId: 'adm_ca', permissions: ['accounts.lock', 'payroll.index'] } as never;

const person = (id: string, over: Partial<Employee> = {}): Employee =>
	({
		id,
		name: id,
		locationId: 'loc_kolkata',
		joinedOn: '2025-04-01',
		leftOn: null,
		ptState: '19',
		skillLevel: 'unskilled',
		pfOn: false,
		esiOn: false,
		structure: { basic: 10_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
		version: 0,
		...over,
	}) as Employee;
const bengal = (minimumWages?: StatePayrollRules['minimumWages']): StatePayrollRules => ({
	stateCode: '19',
	ptFrequency: 'none',
	ptSlabs: [],
	ptMonths: [],
	ptDueDay: 21,
	lwfEmployeePaise: 0,
	lwfEmployerPaise: 0,
	lwfMonths: [],
	lwfDueDay: 15,
	...(minimumWages ? { minimumWages } : {}),
});
const JULY = { from: '2026-07-01', levels: { unskilled: 10_000_00, skilled: 12_000_00 } };
const version = (from: string, createdAt: string, state = bengal([JULY])): PayrollRulesVersion => ({
	...BUILT_IN_PAYROLL_RULES,
	states: [state],
	from,
	id: `prs_${from}`,
	builtIn: false,
	createdAt,
});
const NOTICE: WageNoticeWrite = {
	stateCode: '19',
	dated: '2027-02-20',
	number: '12/MW/2W-1/2027',
	from: '2027-01-01',
	levels: { unskilled: 10_400_00 },
};
const paidRow = (employeeId: string, paidDays = 31) => ({ employeeId, paidDays });

function build(
	options: { people?: Employee[]; versions?: PayrollRulesVersion[]; rows?: unknown[]; runs?: unknown[] } = {},
) {
	const people = options.people ?? [person('emp_shanti')];
	const saved = new Map<string, WageNotice>();
	const notices = {
		list: async () => [...saved.values()],
		get: async (id: string) => saved.get(id) ?? null,
		save: vi.fn(async (notice: WageNotice) => void saved.set(notice.id, notice)),
	};
	const runs = {
		list: async () =>
			options.runs ?? [
				{ month: '2027-02', status: 'draft', rows: [paidRow('emp_shanti', 28)] },
				{ month: '2027-01', status: 'paid', rows: options.rows ?? people.map(({ id }) => paidRow(id)) },
				{ month: '2026-12', status: 'paid', rows: people.map(({ id }) => paidRow(id)) },
			],
	} as never;
	const versions = options.versions ?? [version('2026-04-01', '2026-03-20T06:00:00.000Z')];
	const rules = new PayrollRulesService(
		{ list: async () => [...versions] } as never,
		runs,
		{ append: async () => undefined } as never,
		null,
		null,
		null,
		null,
		null,
		null,
		notices,
	);
	const locations = {
		list: async () => [
			{ id: 'loc_kolkata', name: 'Hatibagan store', stateCode: '19' },
			{ id: 'loc_pune', name: 'Pune store', stateCode: '27' },
		],
	} as never;
	const audit = vi.fn(async () => undefined);
	const revisions = new SalaryRevisionsService(
		{ get: async (id: string) => people.find((e) => e.id === id) ?? null } as never,
		{ get: async () => null } as never,
		rules,
		runs,
		locations,
		{ append: audit } as never,
	);
	const service = new WageNoticesService(
		notices,
		rules,
		{ list: async () => people } as never,
		locations,
		runs,
		revisions,
		{ append: audit } as never,
		dateRulesOver(),
	);
	return { service, rules, versions, saved, audit };
}
const wagesIn = async (rules: PayrollRulesService, month: string) =>
	(await rules.forMonth(month)).states.map((state) => state.minimumWages);

describe('a minimum-wage notice', () => {
	it('lists who is below it before it is saved: ₹400 more a month, and ₹400 for January with February’s pay', async () => {
		const { service, saved } = build();
		expect(await service.preview(NOTICE, boss, now)).toEqual({
			id: 'wn_19_2027-01-01',
			stateCode: '19',
			dated: '2027-02-20',
			number: '12/MW/2W-1/2027',
			from: '2027-01-01',
			paidIn: '2027-02',
			months: ['2027-01'],
			owedINR: 400,
			byHandINR: 0,
			people: [
				{
					employeeId: 'emp_shanti',
					name: 'emp_shanti',
					place: 'Hatibagan store',
					skillLevel: 'unskilled',
					nowINR: 10_000,
					leastINR: 10_400,
					raise: {
						from: '2027-01-01',
						structure: { basic: 10_400, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
						pct: 4,
						moreINR: 400,
						months: ['2027-01'],
						owedINR: 400,
					},
					byHand: null,
				},
			],
			unrated: [],
			replaces: null,
		});
		expect(saved.size).toBe(0);
	});

	it('is saved with who did it, raises nobody, and stands in the rules of a month already paid', async () => {
		const { service, rules, audit } = build();
		expect(await service.save(NOTICE, boss, now)).toMatchObject({ id: 'wn_19_2027-01-01', owedINR: 400 });
		expect(await wagesIn(rules, '2027-01')).toEqual([
			[JULY, { from: '2027-01-01', levels: { unskilled: 10_400_00, skilled: 12_000_00 } }],
		]);
		expect(audit).toHaveBeenCalledTimes(1);
		expect(audit).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'payroll.wage_notice.save',
				actorUserId: 'adm_ca',
				metadata: {
					stateCode: '19',
					from: '2027-01-01',
					dated: '2027-02-20',
					number: '12/MW/2W-1/2027',
					levels: { unskilled: 10_400_00 },
					before: null,
				},
			}),
		);
	});

	it('saved again as it stands changes nothing; put right, it replaces the figures and the log keeps both', async () => {
		const { service, rules, saved, audit } = build();
		await service.save({ ...NOTICE, levels: { unskilled: 10_400_00, skilled: 99_000_00 } }, undefined, now);
		await service.save({ ...NOTICE, levels: { unskilled: 10_400_00, skilled: 99_000_00 } }, boss, now);
		expect(audit).toHaveBeenCalledTimes(1);
		expect(saved.get('wn_19_2027-01-01')?.createdBy).toBeNull();

		// Without the wrong figure the skilled level is back at July's, in the list before saving and after it.
		const skilled = person('emp_shanti', { skillLevel: 'skilled' });
		const other = build({ people: [skilled] });
		await other.service.save({ ...NOTICE, levels: { skilled: 99_000_00 } }, boss, now);
		const before = await other.service.preview(NOTICE, boss, now);
		expect(before).toMatchObject({ replaces: '12/MW/2W-1/2027', people: [{ leastINR: 12_000 }] });
		const after = await other.service.save(NOTICE, boss, now);
		expect(after.people).toEqual(before.people);
		expect(other.audit).toHaveBeenLastCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining({
					before: expect.objectContaining({ levels: { skilled: 99_000_00 } }),
				}),
			}),
		);
		expect((await wagesIn(rules, '2027-01'))[0]).toHaveLength(2);
	});

	it('leaves a version saved after it as that version says, and holds before the company’s first version too', async () => {
		const later = version('2027-03-01', '2027-02-23T06:00:00.000Z', bengal([JULY]));
		const { service, rules, versions } = build();
		await service.save(NOTICE, boss, now);
		versions.push(later);
		expect(await wagesIn(rules, '2027-02')).toEqual([[JULY, expect.objectContaining({ from: '2027-01-01' })]]);
		expect(await wagesIn(rules, '2027-03')).toEqual([[JULY]]);
		// A State without wages so far; and a month before every version, on the built-in rules.
		const bare = build({ versions: [version('2027-02-01', '2026-03-20T06:00:00.000Z', bengal())] });
		await bare.service.save({ ...NOTICE, from: '2026-01-01' }, boss, now);
		expect(await wagesIn(bare.rules, '2027-02')).toEqual([
			[{ from: '2026-01-01', levels: { unskilled: 10_400_00 } }],
		]);
		const early = (await bare.rules.forMonth('2026-02')).states.find((one) => one.stateCode === '19');
		expect(early?.minimumWages).toEqual([{ from: '2026-01-01', levels: { unskilled: 10_400_00 } }]);
	});

	it('stands in every built-in version, also one whose law began after the notice was saved', async () => {
		const { service, rules } = build({ versions: [], runs: [] });
		// The PF ceiling of September made a second built-in version; the notice was saved in May.
		const may = { ...NOTICE, dated: '2026-05-04', from: '2026-05-01' };
		await service.save(may, boss, new Date('2026-05-05T06:00:00.000Z'));
		for (const month of ['2026-05', '2026-10'])
			expect((await rules.forMonth(month)).states.find((one) => one.stateCode === '19')?.minimumWages).toEqual([
				{ from: '2026-05-01', levels: { unskilled: 10_400_00 } },
			]);
	});

	it('looks at the State’s own people only, and says who has no skill level to compare', async () => {
		const { service } = build({
			people: [
				person('emp_pune', { locationId: 'loc_pune' }),
				person('emp_nowhere', { locationId: 'loc_gone' }),
				person('emp_new', { skillLevel: null }),
				person('emp_gone', { leftOn: '2026-12-31' }),
				person('emp_fine', { structure: { ...person('x').structure, basic: 10_400 } }),
			],
		});
		const found = await service.preview(NOTICE, boss, now);
		expect(found.people.map((one) => [one.employeeId, one.place])).toEqual([['emp_nowhere', '']]);
		expect(found.unrated).toEqual(['emp_new']);
	});

	it('names what is to be paid by hand: somebody who left, and somebody whose pay changed since', async () => {
		const raised = { ...person('x').structure, basic: 10_500 };
		const { service } = build({
			people: [
				person('emp_left', { leftOn: '2027-01-31' }),
				person('emp_since', {
					structure: raised,
					salaryHistory: [
						{ from: '2025-04-01', structure: person('x').structure },
						{ from: '2027-02-01', structure: raised },
					] as never,
				}),
			],
		});
		expect(await service.preview(NOTICE, boss, now)).toMatchObject({
			paidIn: null,
			months: [],
			owedINR: 0,
			byHandINR: 800,
			people: [
				{ raise: null, byHand: { why: 'left', on: '2027-01-31', months: ['2027-01'], inr: 400 } },
				{ raise: null, byHand: { why: 'changed', on: '2027-02-01', months: ['2027-01'], inr: 400 } },
			],
		});
	});

	it('owes nothing while no month since its day is paid', async () => {
		const { service } = build({ runs: [] });
		expect(await service.preview(NOTICE, boss, now)).toMatchObject({
			paidIn: null,
			owedINR: 0,
			people: [{ raise: { months: [], owedINR: 0, moreINR: 400 } }],
		});
	});

	it('refuses a State without rules, a notice dated after today, and a notice nobody saved', async () => {
		const { service, saved } = build();
		await expect(service.save({ ...NOTICE, stateCode: '27' }, boss, now)).rejects.toEqual(
			expect.objectContaining({ response: { message: 'wage_notice_state_missing' } }),
		);
		await expect(service.preview({ ...NOTICE, stateCode: '27' }, boss, now)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		for (const work of [service.preview.bind(service), service.save.bind(service)])
			expect(await refusedDay(work({ ...NOTICE, dated: '2027-02-23' }, boss, now))).toMatchObject({
				path: 'dated',
				field: 'payrollRules.noticeDated',
				last: '2027-02-22',
			});
		expect(saved.size).toBe(0);
		await expect(service.view('wn_19_2026-01-01')).rejects.toBeInstanceOf(NotFoundException);
	});
});

describe('the notice as it is sent', () => {
	it('takes a level left out, and refuses a notice without any least pay or without its number', () => {
		expect(WageNoticeWrite.parse(NOTICE)).toEqual(NOTICE);
		expect(WageNoticeWrite.safeParse({ ...NOTICE, levels: {} }).error?.issues[0]?.message).toBe(
			'wage_notice_needs_a_level',
		);
		expect(WageNoticeWrite.safeParse({ ...NOTICE, levels: { unskilled: 0 } }).success).toBe(false);
		expect(WageNoticeWrite.safeParse({ ...NOTICE, number: ' ' }).success).toBe(false);
	});

	it('is worked out and saved by who may lock the books and see payroll, and read by who sees payroll', () => {
		const service = { preview: vi.fn(), save: vi.fn(), view: vi.fn() };
		const routes = new WageNoticesController(service as never);
		routes.preview(NOTICE, boss);
		routes.save(NOTICE, boss);
		routes.view('wn_19_2027-01-01');
		expect(service.preview).toHaveBeenCalledWith(NOTICE, boss);
		expect(service.save).toHaveBeenCalledWith(NOTICE, boss);
		expect(service.view).toHaveBeenCalledWith('wn_19_2027-01-01');
		const needs = (name: 'preview' | 'save' | 'view') =>
			new Reflector().get(PERMISSIONS_KEY, WageNoticesController.prototype[name]);
		expect(needs('preview')).toEqual(['accounts.lock', 'payroll.index']);
		expect(needs('save')).toEqual(['accounts.lock', 'payroll.index']);
		expect(needs('view')).toEqual(['payroll.index']);
	});
});
