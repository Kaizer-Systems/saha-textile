import {
	SalaryRevisionInput,
	type Attendance,
	type Employee,
	type FeatureSwitches,
	type PayrollRun,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { SalaryRevisionsService } from '../src/payroll/salary-revisions';
import { SalaryTemplatesService } from '../src/payroll/salary-templates.service';
import { switchedOffSchemes } from '../src/payroll/switched-off';

/**
 * Payroll follows the Feature switches (owner, 2 Dec 2026, "Follow the switches"): a switched-off PF, ESI, welfare
 * fund, bonus or gratuity is neither deducted, provided nor posted; the run names a switched-off scheme the law applies
 * that month; the schemes table reads "Switched off"; and a salary's breakup counts none of it.
 */

const at = '2026-12-02T06:00:00.000Z';
const now = new Date(at);
const RULES = rulesOf(BUILT_IN_PAYROLL_RULES);

const employee = (id: string, name: string): Employee => ({
	id,
	name,
	code: '',
	designation: '',
	department: '',
	userId: null,
	locationId: 'loc_grh',
	joinedOn: '2025-04-01',
	leftOn: null,
	pan: '',
	aadhaar: '',
	uan: '',
	esiNumber: '',
	ptState: '19',
	taxRegime: 'old',
	dateOfBirth: null,
	taxDeclarations: [],
	bankAccount: '',
	ifsc: '',
	pfOn: true,
	esiOn: true,
	structure: { basic: 9_000, da: 0, hra: 3_000, special: 6_000, conveyance: 0, other: 0 },
	advanceDueINR: 0,
	advancePerMonthINR: 0,
	createdAt: at,
	updatedAt: at,
	version: 0,
});
const PEOPLE = [employee('emp_rina', 'Rina'), employee('emp_amit', 'Amit')];
const attendance = (month: string): Attendance => ({
	month,
	daysInMonth: 31,
	rows: PEOPLE.map((p) => ({ employeeId: p.id, paidDays: 31, leaveTaken: 0, note: '' })),
	lockedAt: at,
	lockedBy: 'adm_clerk',
	version: 1,
});

/** The company's switches as saved; null when they never were. */
const company = (on: FeatureSwitches['on'] | null) => ({
	getFeatures: vi.fn(async () => (on ? ({ on } as FeatureSwitches) : null)),
});

function payroll(switches: ReturnType<typeof company> | null) {
	const runs = new Map<string, PayrollRun>();
	const service = new PayrollService(
		{ list: async () => PEOPLE, get: async (id: string) => PEOPLE.find((p) => p.id === id) ?? null } as never,
		{ get: async (month: string) => attendance(month) } as never,
		{
			list: async () => [...runs.values()],
			get: async (month: string) => runs.get(month) ?? null,
			save: async (r: PayrollRun) => (runs.set(r.month, r), r),
		} as never,
		{} as never,
		{} as never,
		{ append: async () => undefined } as never,
		{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
		{ list: async () => [{ id: 'loc_grh', stateCode: '19' }] } as never,
		{ issue: async () => 'PS/26-27/000001' } as never,
		switches,
	);
	return service;
}

describe('payroll follows the Feature switches (owner, 2 Dec 2026)', () => {
	it('reads every scheme off for switches never saved, none off without the company to read', async () => {
		expect([...(await switchedOffSchemes(company(null)))]).toEqual(['pf', 'esi', 'bonus', 'gratuity', 'lwf']);
		expect([...(await switchedOffSchemes(company({ pf: true, lwf: true, esi: false })))]).toEqual([
			'esi',
			'bonus',
			'gratuity',
		]);
		expect([...(await switchedOffSchemes(null))]).toEqual([]);
	});

	it('takes no PF, ESI or welfare fund that is switched off, and names the welfare fund the law applies', async () => {
		const on = await payroll(company({ payroll: true, pf: true, esi: true, lwf: true })).prepare('2026-12', now);
		const off = await payroll(company({ payroll: true })).prepare('2026-12', now);
		const [rinaOn, rinaOff] = [on.rows[0], off.rows[0]];
		// With the switches on, December takes PF, ESI and the welfare fund.
		expect(rinaOn).toMatchObject({ pfEmployeePaise: 108_000, lwfEmployeePaise: 300, lwfEmployerPaise: 1_500 });
		expect(rinaOn?.esiEmployeePaise).toBeGreaterThan(0);
		// Switched off, none of them, and nothing for the employer either.
		expect(rinaOff).toMatchObject({
			pfEmployeePaise: 0,
			pfEmployerPaise: 0,
			esiEmployeePaise: 0,
			esiEmployerPaise: 0,
			lwfEmployeePaise: 0,
			lwfEmployerPaise: 0,
			gratuityPaise: 0,
			bonusPaise: 0,
		});
		expect([off.pfAdminPaise, off.edliPaise]).toEqual([0, 0]);
		expect((rinaOff?.netPaise ?? 0) - (rinaOn?.netPaise ?? 0)).toBe(
			(rinaOn?.pfEmployeePaise ?? 0) + (rinaOn?.esiEmployeePaise ?? 0) + 300,
		);
		// Two people: below PF's and ESI's headcounts, so only the welfare fund, due in December, is named.
		expect([on.schemesOff, off.schemesOff]).toEqual([[], ['lwf']]);
		// November has no welfare fund due, so nothing is named.
		expect((await payroll(company({ payroll: true })).prepare('2026-11', now)).schemesOff).toEqual([]);
	});

	it('works out the year both ways without a switched-off PF', async () => {
		const withPf = await payroll(company({ pf: true, esi: true })).incomeTax('emp_rina', '2026-12');
		const without = await payroll(company({})).incomeTax('emp_rina', '2026-12');
		// The old regime counts PF under 80C: none when PF is switched off.
		expect(withPf.old.deductionsPaise).toBeGreaterThan(without.old.deductionsPaise);
	});

	it('reads "Switched off" in the schemes table for a switched-off scheme', async () => {
		const returns = new PayrollReturnsService(
			{ list: async () => [], get: async () => null } as never,
			{ list: async () => PEOPLE } as never,
			{} as never,
			{} as never,
			{} as never,
			{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
			{} as never,
			{} as never,
			company({ pf: true }),
		);
		const lines = await returns.schemes('2026-12');
		expect(Object.fromEntries(lines.map((l) => [l.scheme, l.status]))).toMatchObject({
			pf: 'voluntary',
			esi: 'switched_off',
			pt: 'applies',
			lwf: 'switched_off',
		});
	});

	it('splits a CTC with no switched-off PF, ESI or gratuity in it', async () => {
		const templates = (on: FeatureSwitches['on']) =>
			new SalaryTemplatesService(
				{} as never,
				{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
				company(on),
			);
		const parts = [
			{ head: 'basic', how: 'percent', value: 50 },
			{ head: 'hra', how: 'percent', value: 25 },
			{ head: 'special', how: 'rest', value: 0 },
		] as never;
		const covered = await templates({ pf: true, esi: true, gratuity: true }).previewCtc(parts, 216_000, now);
		const none = await templates({}).previewCtc(parts, 216_000, now);
		expect(covered.employerINR).toBeGreaterThan(0);
		expect(none.employerINR).toBe(0);
	});

	it('revises a salary with no switched-off PF, ESI or gratuity in its breakup', async () => {
		const revisions = (on: FeatureSwitches['on']) =>
			new SalaryRevisionsService(
				{
					get: async (id: string) => PEOPLE.find((p) => p.id === id) ?? null,
					save: async () => undefined,
				} as never,
				{ get: async () => null } as never,
				{ forMonth: async () => RULES, usedBy: async () => RULES } as never,
				{ list: async () => [] } as never,
				{ list: async () => [{ id: 'loc_grh', stateCode: '19' }] } as never,
				{ append: async () => undefined } as never,
				null,
				null,
				company(on),
			);
		const input = SalaryRevisionInput.parse({
			from: '2027-01-01',
			reason: 'Annual increment',
			way: { kind: 'percent', pct: 10 },
		});
		const covered = await revisions({ pf: true, esi: true, gratuity: true }).preview('emp_rina', input);
		const none = await revisions({}).preview('emp_rina', input);
		expect(JSON.stringify(covered)).not.toBe(JSON.stringify(none));
	});
});
