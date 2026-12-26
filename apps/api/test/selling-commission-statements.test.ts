import {
	CommissionMonthView,
	CommissionStatement,
	type CommissionEntry,
	type Employee,
	type PayrollRun,
} from '@saha-textile/contracts';
import { istDay } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { CommissionStatementsService } from '../src/commission/commission-statements.service';
import type { DocumentData } from '../src/documents/document-data';
import { CommissionMemory, entry, person, place, ruleSet, takeBack } from './selling-commission-memory';

/**
 * Payroll › Sales commission and My commission (pictures d1, d2; decision S12): who sees whose commission, where each
 * sale stands for a payroll month, the figures, and the printed statements. November's run is approved, December's is
 * a draft.
 */

const TODAY = istDay(new Date());
const SOURAV = person({ id: 'emp_sourav', name: 'Sourav Ghosh', code: 'E002', locationId: 'loc_kol' });
const ANINDITA = person({ id: 'emp_anindita', name: 'Anindita Roy', code: 'E003', userId: 'adm_anindita' });

function setup(
	over: {
		staff?: Employee[];
		entries?: CommissionEntry[];
		scope?: { all: boolean; ids: string[] };
		runs?: Array<Pick<PayrollRun, 'month' | 'status'>>;
	} = {},
) {
	const memory = new CommissionMemory();
	memory.ruleSets.set('crs_1', ruleSet());
	memory.settings = {
		enabled: true,
		switchedAt: null,
		switchedBy: null,
		shops: [
			{ locationId: 'loc_mad', enabled: true, ruleSetId: 'crs_1', since: null, updatedBy: null },
			{ locationId: 'loc_new', enabled: false, ruleSetId: null, since: null, updatedBy: null },
			{ locationId: 'loc_two', enabled: true, ruleSetId: 'crs_1', since: null, updatedBy: null },
			{ locationId: 'loc_kol', enabled: true, ruleSetId: 'crs_gone', since: null, updatedBy: null },
		],
		revision: 1,
		updatedBy: null,
	};
	memory.add(...(over.entries ?? [entry()]));
	const staff = over.staff ?? [person(), SOURAV, ANINDITA];
	const sellersRead: Array<string | null | undefined> = [];
	const printed: DocumentData[][] = [];
	const service = new CommissionStatementsService(
		memory,
		{ list: async () => [...staff], get: async (id: string) => staff.find((one) => one.id === id) ?? null },
		{ list: async () => [place('loc_mad', 'Madhyamgram shop'), place('loc_kol', 'Kolkata shop')] },
		{
			list: async () =>
				(over.runs ?? [
					{ month: '2026-11', status: 'posted' },
					{ month: '2026-12', status: 'draft' },
				]) as PayrollRun[],
		},
		{ scope: async () => ({ current: null, ...(over.scope ?? { all: true, ids: [] }) }) } as never,
		{
			sellerOf: async (ref: { locationId?: string | null }) => {
				sellersRead.push(ref.locationId);
				return { name: 'K.R. Marketing', lines: [`at ${ref.locationId}`] };
			},
			renderActiveCopies: async (_doc: string, copies: DocumentData[]) => {
				printed.push(copies);
				return new Uint8Array([copies.length]);
			},
		} as never,
	);
	return { memory, service, sellersRead, printed };
}
const refused = (status: number, message: string) => ({ status, response: { message } });

describe('the month page (d1)', () => {
	it('lists everyone with commission by shop and name, each with where their money stands, and the totals', async () => {
		const { service } = setup({
			staff: [person(), SOURAV, ANINDITA, person({ id: 'emp_moved', name: 'Bimal Das', locationId: 'loc_gone' })],
			entries: [
				// Sohini: ₹100 fell due in November, whose run is approved without it: December pays it, less ₹40 taken back.
				entry(),
				takeBack(),
				entry({ id: 'ce_hold', payDate: '2027-01-31', amountINR: 250, earnedINR: 250 }),
				entry({ id: 'ce_paid', paidMonth: '2026-11', paidRunId: 'pay_1', amountINR: 45.71, earnedINR: 45.71 }),
				entry({ id: 'ce_2', employeeId: 'emp_sourav' }),
				entry({ id: 'ce_3', employeeId: 'emp_anindita' }),
				entry({ id: 'ce_4', employeeId: 'emp_moved' }),
			],
		});
		const view = CommissionMonthView.parse(await service.month('2026-12', undefined));
		expect(view.rows.map((row) => [row.name, row.locationName])).toEqual([
			['Bimal Das', ''],
			['Sourav Ghosh', 'Kolkata shop'],
			['Anindita Roy', 'Madhyamgram shop'],
			['Sohini Pal', 'Madhyamgram shop'],
		]);
		expect(view.rows[3]).toMatchObject({
			code: 'E015',
			earnedThisYearINR: 395.71,
			onHoldINR: 250,
			dueINR: 60,
			paidINR: 45.71,
			takenBackINR: 40,
		});
		expect(view.totals).toMatchObject({ earnedThisYearINR: 695.71, dueINR: 360 });
		expect(view).toMatchObject({ month: '2026-12', runStatus: 'draft', commissionOn: true });
	});

	it('leaves out people whose lines earned nothing or were dropped, and says a month has no run', async () => {
		const { memory, service } = setup({
			entries: [
				entry({ amountINR: 0, earnedINR: 0 }),
				takeBack({ employeeId: 'emp_sourav', status: 'cancelled' }),
			],
		});
		memory.settings = null;
		await expect(service.month('2027-01', undefined)).resolves.toMatchObject({
			rows: [],
			runStatus: null,
			commissionOn: false,
			totals: { earnedThisYearINR: 0, dueINR: 0 },
		});
	});

	it('shows a store manager their own shops’ people, and those of shops they may only look at', async () => {
		const entries = [entry(), entry({ id: 'ce_2', employeeId: 'emp_sourav' })];
		const { service } = setup({ entries, scope: { all: false, ids: ['loc_mad'] } });
		const names = async (principal?: Partial<AuthenticatedPrincipal>) =>
			(await service.month('2026-12', principal as AuthenticatedPrincipal)).rows.map((row) => row.name);
		expect(await names()).toEqual(['Sohini Pal']);
		const reach = { act: { every: false, ids: ['loc_mad'] }, see: { every: false, ids: ['loc_mad', 'loc_kol'] } };
		expect(await names({ reach } as never)).toEqual(['Sourav Ghosh', 'Sohini Pal']);
	});
});

describe('one person’s statement (d2)', () => {
	it('lists the year’s sales in order with where each stands, and older ones still waiting', async () => {
		const { service } = setup({
			entries: [
				entry({ id: 'ce_later', saleDate: '2026-11-20', payDate: '2026-12-20' }),
				entry({ id: 'ce_second', createdAt: '2026-11-02T09:00:00.000Z' }),
				entry(),
				entry({ id: 'ce_cut', status: 'cancelled', amountINR: 0, saleDate: '2026-11-03' }),
				entry({ id: 'ce_paid', saleDate: '2026-10-05', payDate: '2026-10-12', paidMonth: '2026-10' }),
				takeBack({ saleDate: '2026-10-06' }),
				// Last financial year: paid this year, still on hold, due now, and paid last year.
				entry({ id: 'ce_ly_paid', saleDate: '2026-02-01', payDate: '2026-04-30', paidMonth: '2026-04' }),
				entry({ id: 'ce_ly_hold', saleDate: '2026-02-02', payDate: '2027-06-30' }),
				entry({ id: 'ce_ly_due', saleDate: '2026-02-03', payDate: '2026-12-31' }),
				entry({ id: 'ce_ly_done', saleDate: '2026-02-04', payDate: '2026-02-28', paidMonth: '2026-02' }),
				// Sold after the month asked.
				entry({ id: 'ce_next', saleDate: '2027-01-05', payDate: '2027-01-12' }),
				entry({ id: 'ce_nothing', amountINR: 0, earnedINR: 0 }),
			],
		});
		const statement = CommissionStatement.parse(await service.statement('emp_sohini', '2026-12', undefined));
		expect(statement.rows.map((row) => [row.id, row.standing, row.payrollMonth])).toEqual([
			['ce_ly_paid', 'paid', '2026-04'],
			['ce_ly_hold', 'onHold', '2027-06'],
			['ce_ly_due', 'due', '2026-12'],
			['ce_paid', 'paid', '2026-10'],
			['ce_back', 'takenBack', '2026-12'],
			['ce_1', 'due', '2026-12'],
			['ce_second', 'due', '2026-12'],
			['ce_cut', 'takenBack', null],
			['ce_later', 'due', '2026-12'],
		]);
		expect(statement.counts).toEqual({ all: 9, onHold: 1, due: 4, paid: 2, takenBack: 2 });
		expect(statement).toMatchObject({
			month: '2026-12',
			commissionOn: true,
			employee: {
				name: 'Sohini Pal',
				designation: 'Sales',
				locationName: 'Madhyamgram shop',
				ruleSetName: 'Madhyamgram — sales staff',
			},
		});
	});

	it('has no rule set or place name for a shop whose set or place is gone', async () => {
		const { memory, service } = setup({ staff: [SOURAV, person({ locationId: 'loc_gone' })] });
		expect((await service.statement('emp_sourav', '2026-12', undefined)).employee).toMatchObject({
			locationName: 'Kolkata shop',
			ruleSetName: null,
		});
		memory.settings = null;
		await expect(service.statement('emp_sohini', '2026-12', undefined)).resolves.toMatchObject({
			commissionOn: false,
			employee: { locationName: '', ruleSetName: null },
		});
	});

	it('refuses a person who is not there or whose shop the reader may not see', async () => {
		const { service } = setup({ scope: { all: false, ids: ['loc_kol'] } });
		await expect(service.statement('emp_none', '2026-12', undefined)).rejects.toMatchObject(
			refused(404, 'employee_not_found'),
		);
		await expect(service.statement('emp_sohini', '2026-12', undefined)).rejects.toMatchObject(
			refused(403, 'location_out_of_scope'),
		);
		await expect(service.statement('emp_sourav', '2026-12', undefined)).resolves.toMatchObject({
			employee: { id: 'emp_sourav' },
		});
		const looks = { reach: { act: { every: false, ids: ['loc_kol'] }, see: { every: true, ids: [] } } };
		await expect(service.statement('emp_sohini', '2026-12', looks as never)).resolves.toMatchObject({
			employee: { id: 'emp_sohini' },
		});
	});
});

describe('My commission (S12)', () => {
	const mine = (service: CommissionStatementsService, userId?: string) =>
		service.mine('2026-12', userId ? ({ userId } as AuthenticatedPrincipal) : undefined);

	it('finds the signed-in person’s own record: the one on the payroll, else the latest', async () => {
		const old = person({ id: 'emp_old', userId: 'adm_sohini', leftOn: '2024-03-31', joinedOn: '2022-04-01' });
		const again = person({ id: 'emp_again', userId: 'adm_sohini', joinedOn: '2025-04-01', leftOn: TODAY });
		const { service } = setup({ staff: [old, again, ANINDITA] });
		expect((await mine(service, 'adm_sohini')).employee.id).toBe('emp_again');
		expect((await mine(service, 'adm_anindita')).employee.id).toBe('emp_anindita');
		const left = setup({ staff: [old, person({ ...again, leftOn: '2025-12-31' })] });
		expect((await mine(left.service, 'adm_sohini')).employee.id).toBe('emp_again');
	});

	it('refuses a sign-in no employee record is tied to', async () => {
		const { service } = setup();
		await expect(mine(service, 'adm_owner')).rejects.toMatchObject(refused(404, 'attendance_no_employee'));
		// Nobody signed in never matches the people whose record has no sign-in.
		await expect(mine(service)).rejects.toMatchObject(refused(404, 'attendance_no_employee'));
	});
});

describe('the printed statements', () => {
	it('prints everyone the month lists, each their own page, reading each shop’s seller lines once', async () => {
		const { service, printed, sellersRead } = setup({
			entries: [
				entry(),
				entry({ id: 'ce_2', employeeId: 'emp_sourav' }),
				entry({ id: 'ce_3', employeeId: 'emp_anindita' }),
			],
		});
		const file = await service.statementsPdf('2026-12', undefined);
		expect(file).toEqual({ fileName: 'commission-statements-2026-12.pdf', data: new Uint8Array([3]) });
		expect(printed[0]?.map((page) => [page.values['employeeName'], page.values['location']])).toEqual([
			['Sourav Ghosh', 'Kolkata shop'],
			['Anindita Roy', 'Madhyamgram shop'],
			['Sohini Pal', 'Madhyamgram shop'],
		]);
		expect(printed[0]?.[0]?.seller).toMatchObject({ lines: ['at loc_kol'] });
		expect(sellersRead).toEqual(['loc_kol', 'loc_mad']);
	});

	it('has nothing to print for a month nobody is listed in', async () => {
		await expect(setup({ entries: [] }).service.statementsPdf('2026-12', undefined)).rejects.toMatchObject(
			refused(404, 'commission_statement_none'),
		);
	});

	it('prints one person’s, or the reader’s own, named after them', async () => {
		const { service, printed } = setup({ staff: [person({ userId: 'adm_1', name: 'Sohini D. Pal' })] });
		await expect(service.statementPdf('emp_sohini', '2026-12', undefined)).resolves.toMatchObject({
			fileName: 'commission-statement-2026-12-Sohini-D-Pal.pdf',
		});
		await expect(service.minePdf('2026-11', { userId: 'adm_1' } as AuthenticatedPrincipal)).resolves.toMatchObject({
			fileName: 'commission-statement-2026-11-Sohini-D-Pal.pdf',
		});
		expect(printed.map((copies) => copies[0]?.values['month'])).toEqual(['December 2026', 'November 2026']);
		await expect(service.statementPdf('emp_none', '2026-12', undefined)).rejects.toMatchObject(
			refused(404, 'employee_not_found'),
		);
	});
});
