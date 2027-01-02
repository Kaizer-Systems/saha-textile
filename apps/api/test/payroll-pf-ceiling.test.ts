import type { Employee, PayrollRow, PayrollRulesVersion, PayrollRun } from '@saha-textile/contracts';
import { PayrollRun as PayrollRunShape, PayslipEditsInput } from '@saha-textile/contracts';
import { PF_CEILING_SEPT_2026 } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import { PayrollReturnsService } from '../src/payroll/payroll-returns.service';
import {
	BUILT_IN_PAYROLL_RULES,
	BUILT_IN_VERSIONS,
	builtInRulesOn,
	PayrollRulesService,
	rulesOf,
} from '../src/payroll/payroll-rules.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { dateRulesOver } from './date-rules-memory';
import { editsAsRead } from './edit-as-read';
import { AT, countedBooks, memoryStores, NOW, payrollDesk, person, sheetOf, step } from './payroll-desk';
import { inSteps } from './steps';

/**
 * The PF wage ceiling of 17 September 2026, ₹25,000 in place of ₹15,000 (S.O. 5109(E)), from the dated versions to the
 * payslip, the ECR and the books. September is worked in two parts by days, as the EPFO answers it; the figures are
 * worked by hand beside each case. A month approved before the software had the ceiling prints as it did.
 */
const rs = (rupees: number) => Math.round(rupees * 100);
const basic = (amount: number) => ({ basic: amount, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 });
const member = (id: string, pay: number, over: Partial<Employee> = {}) =>
	person(id, { pfOn: true, uan: `UAN-${id}`, structure: basic(pay), ...over });

const ASHA = member('asha', 20_000);
/** Joined on the 20th: 11 days of ₹60,000 are ₹22,000. */
const BINU = member('binu', 60_000, { joinedOn: '2026-09-20', locationId: 'loc_shop' });
/** Left on the 10th: 10 days of ₹60,000 are ₹20,000. */
const CHITRA = member('chitra', 60_000, { leftOn: '2026-09-10' });

const versionsOver = (stored: PayrollRulesVersion[] = []) =>
	new PayrollRulesService(
		{ list: async () => [...stored] } as never,
		{ list: async () => [] } as never,
		{ append: async () => undefined } as never,
		inSteps,
	);
const own = (from: string, over: Partial<PayrollRulesVersion> = {}): PayrollRulesVersion => ({
	...BUILT_IN_PAYROLL_RULES,
	id: `prs_${from}`,
	from,
	builtIn: false,
	...over,
});
/** The release before: the one built-in version for every month. */
const ONE = rulesOf(BUILT_IN_PAYROLL_RULES);
const releaseBefore = { forMonth: async () => ONE, usedBy: async () => ONE };

function setup(people: Employee[], versions: Pick<PayrollRulesService, 'forMonth' | 'usedBy'> = versionsOver()) {
	const stores = memoryStores(people, [
		sheetOf('2026-08', people),
		sheetOf('2026-09', people, { binu: 11, chitra: 10 }),
		sheetOf('2026-10', people),
	]);
	const books = countedBooks();
	return { stores, books, desk: payrollDesk({ stores, books, versions }), returns: returnsOver(stores, versions) };
}
function returnsOver(
	stores: ReturnType<typeof memoryStores>,
	versions: Pick<PayrollRulesService, 'forMonth' | 'usedBy'>,
) {
	return new PayrollReturnsService(
		stores.runs as never,
		stores.employees as never,
		{ list: async () => [], payments: async () => [] } as never,
		{ get: async (id: string) => ({ id, name: id, stateCode: '19' }) } as never,
		versions as never,
		{ schedule: async () => ({ rows: [] }) } as never,
		{ shownOf: async () => ({ legalName: 'K.R. Marketing', tradeName: 'Saha Textile' }) } as never,
		null,
		null,
		null,
		dateRulesOver(),
	);
}
const rowIn = (run: PayrollRun, id: string) => run.rows.find((row) => row.employeeId === id) as PayrollRow;
/** The PF of a row: the wages it was worked on, the employee's share, the employer's, and the pension scheme's of it. */
const pfIn = (run: PayrollRun, id: string) => {
	const row = rowIn(run, id);
	return [row.pfBasePaise, row.pfEmployeePaise / 100, row.pfEmployerPaise / 100, row.epsPaise / 100];
};
const ecrOf = async (returns: PayrollReturnsService, month: string) =>
	(await returns.file('pf', month)).text
		.trim()
		.split(/\r?\n/)
		.map((line) => line.split('#~#'));

describe('the dated versions of the payroll rules', () => {
	it('hold a built-in version from the ceiling’s first day, the rest as the one before, its source as the note', () => {
		const [first, second, ...more] = BUILT_IN_VERSIONS;
		expect(more).toEqual([]);
		expect(first).toBe(BUILT_IN_PAYROLL_RULES);
		expect(second).toEqual({
			...BUILT_IN_PAYROLL_RULES,
			id: 'prs_built_in_2026-09-17',
			from: '2026-09-17',
			pfWageCapPaise: rs(25_000),
			epsCapPaise: rs(2_083),
			note: PF_CEILING_SEPT_2026.source,
			createdAt: '2026-09-17T00:00:00.000Z',
		});
		expect(builtInRulesOn('2026-09-16')).toBe(first);
		expect(builtInRulesOn('2026-09-17')).toBe(second);
	});

	it('give September both ceilings by the day, and every other month the one it has', async () => {
		const versions = versionsOver();
		const september = await versions.forMonth('2026-09');
		expect(september.pfCeilings.map(({ from, to, pfWageCapPaise }) => [from, to, pfWageCapPaise])).toEqual([
			['2026-09-01', '2026-09-16', rs(15_000)],
			['2026-09-17', '2026-09-30', rs(25_000)],
		]);
		expect(september.pay.pfWageCapPaise).toBe(rs(25_000));
		for (const [month, cap] of [
			['2026-08', 15_000],
			['2026-10', 25_000],
		] as const) {
			const rules = await versions.forMonth(month);
			expect([rules.pfCeilings, rules.pay.pfWageCapPaise]).toEqual([[], rs(cap)]);
		}
	});

	it('read the days before the company’s first version from the built-in rules of the time', async () => {
		const versions = versionsOver([own('2026-03-11', { pfWageCapPaise: rs(18_000) })]);
		expect((await versions.forMonth('2026-03')).pfCeilings.map((part) => [part.to, part.pfWageCapPaise])).toEqual([
			['2026-03-10', rs(15_000)],
			['2026-03-31', rs(18_000)],
		]);
	});

	it('find the version a run used by its first day, the built-in one when the company has none from then', async () => {
		const versions = versionsOver([own('2026-06-01', { pfRatePct: 10 }), own('2026-09-17', { pfRatePct: 11 })]);
		const rateOf = async (rulesFrom: string) => (await versions.usedBy({ rulesFrom })).pay.pfRatePct;
		expect(await Promise.all(['2026-06-01', '2026-09-17', '2025-11-21'].map(rateOf))).toEqual([10, 11, 12]);
		expect((await versionsOver().usedBy({ rulesFrom: '2026-04-01' })).pay.pfWageCapPaise).toBe(rs(15_000));
		expect((await versionsOver().usedBy({ rulesFrom: '2026-09-17' })).pay.pfWageCapPaise).toBe(rs(25_000));
	});
});

describe('a run of September 2026', () => {
	it('works each person’s PF on the ceilings of the days they were employed, and keeps the wages it was on', async () => {
		const { desk } = setup([ASHA, BINU, CHITRA]);
		const run = await desk.prepare('2026-09', NOW);
		expect(run.rulesFrom).toBe('2026-09-17');
		// (15,000 × 16 + 20,000 × 14) ÷ 30 = ₹17,333.33, the EPFO's own example.
		expect(pfIn(run, 'asha')).toEqual([1_733_333, 2_080, 2_080, 1_444]);
		// Employed after the 17th only: ₹22,000 within the whole ₹25,000.
		expect(pfIn(run, 'binu')).toEqual([rs(22_000), 2_640, 2_640, 1_833]);
		// Employed before the 17th only: ₹20,000 within ₹15,000.
		expect(pfIn(run, 'chitra')).toEqual([rs(15_000), 1_800, 1_800, 1_250]);
		// EDLI 0.5% of 17,333.33 + 22,000 + 15,000 = ₹271.67; the admin charges are below the least of ₹500.
		expect([run.pfAdminPaise, run.edliPaise]).toEqual([rs(500), rs(272)]);
	});

	it('posts it balanced, the charges shared by the wages kept, and names those wages on the payslip and in the ECR', async () => {
		const { desk, books, returns } = setup([ASHA, BINU, CHITRA]);
		await desk.prepare('2026-09', NOW);
		await step(desk, '2026-09', 'approved');
		await step(desk, '2026-09', 'posted');
		const [entry] = [...books.entries.values()];
		const lines = entry?.lines ?? [];
		const total = (side: 'debitPaise' | 'creditPaise') => lines.reduce((sum, line) => sum + (line[side] ?? 0), 0);
		expect(total('debitPaise')).toBe(total('creditPaise'));
		const employer = books.ledger;
		const pf = (await employer.chart()).ledgers.find((ledger) => ledger.name === 'Employer PF contribution');
		// ₹772 of charges by 32,333.33 and 22,000 of wages, in whole rupees: ₹459 and ₹313, beside 2,080 + 1,800 and 2,640.
		expect(
			lines.filter((line) => line.ledger.id === pf?.id).map((line) => [line.locationId, line.debitPaise]),
		).toEqual([
			['loc_bar', rs(3_880 + 459)],
			['loc_shop', rs(2_640 + 313)],
		]);
		const slip = await returns.payslip('2026-09', 'asha');
		expect(slip.deductions.find((line) => line.key === 'pf')).toMatchObject({
			paise: rs(2_080),
			wagesPaise: 1_733_333,
			ratePct: 12,
		});
		// UAN, name, gross, EPF, EPS and EDLI wages, employee, pension scheme, the rest to the fund, days not worked, refund.
		expect(await ecrOf(returns, '2026-09')).toEqual([
			['UAN-asha', 'ASHA', '20000', '17333', '17333', '17333', '2080', '1444', '636', '0', '0'],
			['UAN-binu', 'BINU', '22000', '22000', '22000', '22000', '2640', '1833', '807', '19', '0'],
			['UAN-chitra', 'CHITRA', '20000', '15000', '15000', '15000', '1800', '1250', '550', '20', '0'],
		]);
	});

	it('works October on the whole new ceiling', async () => {
		const { desk } = setup([ASHA, member('dipa', 40_000)]);
		const run = await desk.prepare('2026-10', NOW);
		expect(pfIn(run, 'asha')).toEqual([rs(20_000), 2_400, 2_400, 1_666]);
		expect(pfIn(run, 'dipa')).toEqual([rs(25_000), 3_000, 3_000, 2_083]);
	});

	it('works an edited payslip in the same parts, and undone it is the run’s own again', async () => {
		const versions = versionsOver();
		const { desk, stores } = setup([ASHA, BINU], versions);
		const prepared = await desk.prepare('2026-09', NOW);
		const service = new PayslipEditsService(
			stores.runs as never,
			stores.employees as never,
			versions as never,
			{ append: async () => undefined } as never,
			{ accept: async () => ({}) } as never,
		);
		const editor = editsAsRead(service, stores.runs);
		const head = (paise: number) =>
			PayslipEditsInput.parse({ heads: { basic: paise }, reasons: { basic: 'Agreed' } });
		// (15,000 × 16 + 18,000 × 14) ÷ 30 = ₹16,400.
		const edited = await editor.edit('2026-09', 'asha', head(rs(18_000)), undefined, NOW);
		expect(pfIn(edited, 'asha')).toEqual([rs(16_400), 1_968, 1_968, 1_366]);
		expect(edited.edliPaise).toBe(rs(192));
		// Joined after the 17th: ₹26,000 within the whole ₹25,000.
		const joiner = await editor.edit('2026-09', 'binu', head(rs(26_000)), undefined, NOW);
		expect(pfIn(joiner, 'binu')).toEqual([rs(25_000), 3_000, 3_000, 2_083]);
		await editor.edit('2026-09', 'asha', PayslipEditsInput.parse({}), undefined, NOW);
		const undone = await editor.edit('2026-09', 'binu', PayslipEditsInput.parse({}), undefined, NOW);
		for (const id of ['asha', 'binu']) expect(pfIn(undone, id)).toEqual(pfIn(prepared, id));
	});
});

describe('a month approved before the software had the ceiling', () => {
	/** A run as the release before kept it: PF on ₹15,000 at most, by the version of 1 April, no wages kept. */
	const older = (month: string, status: PayrollRun['status']) => {
		const row = {
			employeeId: 'asha',
			name: 'asha',
			locationId: 'loc_bar',
			paidDays: month === '2026-08' ? 31 : 30,
			grossPaise: rs(20_000),
			pfWagesPaise: rs(20_000),
			pfEmployeePaise: rs(1_800),
			pfEmployerPaise: rs(1_800),
			epsPaise: rs(1_250),
			esiEmployeePaise: 0,
			esiEmployerPaise: 0,
			ptPaise: rs(130),
			tdsPaise: 0,
			advancePaise: 0,
			netPaise: rs(18_070),
			headsPaise: { basic: rs(20_000) },
		};
		return PayrollRunShape.parse({
			id: `pay_${month}`,
			month,
			status,
			rows: [row],
			rulesFrom: '2026-04-01',
			pfAdminPaise: rs(500),
			edliPaise: rs(75),
			createdAt: AT,
			updatedAt: AT,
			version: 0,
		});
	};
	const withRuns = async (...months: string[]) => {
		const { stores, books } = setup([ASHA]);
		for (const month of months) await stores.runs.save(older(month, 'posted'), null);
		return { stores, books };
	};

	it.each([
		['the built-in rules', []],
		[
			'the company’s own, with the version the release adds',
			[own('2026-04-01'), own('2026-09-17', PF_CEILING_SEPT_2026)],
		],
	])('prints August’s and September’s payslips and ECRs as before, with %s', async (_, stored) => {
		const { stores } = await withRuns('2026-08', '2026-09');
		const [before, now] = [releaseBefore, versionsOver(stored)].map((versions) => returnsOver(stores, versions));
		for (const month of ['2026-08', '2026-09']) {
			const slip = await now?.payslip(month, 'asha');
			expect(slip).toEqual(await before?.payslip(month, 'asha'));
			expect(slip?.deductions.find((line) => line.key === 'pf')).toMatchObject({ wagesPaise: rs(15_000) });
			expect(await now?.file('pf', month)).toEqual(await before?.file('pf', month));
			expect(await ecrOf(now as PayrollReturnsService, month)).toEqual([
				['UAN-asha', 'ASHA', '20000', '15000', '15000', '15000', '1800', '1250', '550', '0', '0'],
			]);
		}
	});

	it('posts an approved September with the figures it was approved with', async () => {
		const { stores, books, desk } = setup([ASHA]);
		await stores.runs.save(older('2026-09', 'approved'), null);
		await step(desk, '2026-09', 'posted');
		const pf = (await books.ledger.chart()).ledgers.find((ledger) => ledger.name === 'PF payable');
		// 1,800 from each side, 500 of admin charges and 75 of EDLI.
		expect(books.balance(pf?.id ?? '')).toBe(-rs(4_175));
	});

	it('never calls a month approved or posted out of date, and leaves it as it is', async () => {
		const { stores, desk } = setup([ASHA]);
		for (const [month, status] of [
			['2026-08', 'posted'],
			['2026-09', 'approved'],
		] as const) {
			await stores.runs.save(older(month, status), null);
			const before = await stores.runs.get(month);
			expect(await desk.getRun(month)).toEqual({ ...before, outOfDate: null, postHold: null });
			expect(await stores.runs.get(month)).toEqual(before);
		}
	});

	/** The figures of a person whose ₹12,000 of PF wages no ceiling touches: 1,440 of PF, 1,000 to the pension scheme. */
	const BELOW: Partial<PayrollRow> = {
		grossPaise: rs(12_000),
		pfWagesPaise: rs(12_000),
		pfEmployeePaise: rs(1_440),
		pfEmployerPaise: rs(1_440),
		epsPaise: rs(1_000),
		esiEmployeePaise: 0,
		ptPaise: rs(110),
		netPaise: rs(10_450),
		headsPaise: { basic: rs(12_000) },
	};

	it.each([
		['September with nobody above ₹15,000', '2026-09', member('asha', 12_000), BELOW, 60],
		['October with nobody above ₹15,000', '2026-10', member('asha', 12_000), BELOW, 60],
		['August, above ₹15,000 too', '2026-08', ASHA, {}, 75],
	])('asks for no new preparation of a draft of %s, and approves and posts it', async (_, month, e, over, edli) => {
		const { stores, desk } = setup([e]);
		const made = await desk.prepare(month, NOW);
		// As the release before kept it: the version of 1 April, and no wages beside the PF.
		const [row] = made.rows as [PayrollRow];
		const { pfBasePaise: _base, ...plain } = row;
		expect(plain).toMatchObject(over);
		const saved = { ...made, rows: [plain], rulesFrom: '2026-04-01', schemesFrom: '2026-04-01' };
		expect(saved.edliPaise).toBe(rs(edli));
		await stores.runs.save(saved, made.version);
		expect((await desk.getRun(month))?.outOfDate).toBeNull();
		await step(desk, month, 'approved');
		const posted = await step(desk, month, 'posted');
		// Approved, it also keeps what the payslip says of the person; its figures are the ones prepared.
		const { onPayslip, ...figures } = posted.rows[0] as PayrollRow;
		expect([posted.rows.length, figures]).toEqual([1, plain]);
		expect(onPayslip?.ratesPaise['basic']).toBe(plain.monthSalaryPaise);
	});

	it('names in a draft of September only who earns above ₹15,000, and preparing it again puts it right', async () => {
		const { stores, desk } = setup([ASHA]);
		await stores.runs.save(older('2026-09', 'draft'), null);
		const draft = await desk.getRun('2026-09');
		expect(draft?.outOfDate).toEqual([
			// ₹20,000 less PF ₹2,080 and professional tax ₹130, in place of ₹1,800.
			{ employeeId: 'asha', name: 'asha', netPaise: rs(18_070), netNowPaise: rs(17_790) },
		]);
		expect(pfIn(await desk.prepare('2026-09', NOW), 'asha')).toEqual([1_733_333, 2_080, 2_080, 1_444]);
	});
});
