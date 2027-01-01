import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoAttendanceDayRepository } from '@saha-textile/adapters-db-mongo';
import { EmployeeWrite, PayrollRulesWrite } from '@saha-textile/contracts';
import { addDays, leaveStartFor } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PayrollRulesService } from '../src/payroll/payroll-rules.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { canRun, owner, OWNER_ID, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';
import { ask, copiesOn, signIn, type SignedIn } from './accuracy/over-http';
import { formKey, savesOnce } from './accuracy/saves-once';

/**
 * Leave, penalty corrections, salary structures and commission rules: each save adds one record, however often its form
 * is sent and to whichever copy of the API (`savesOnce`).
 *
 *   node scripts/secrets/test-login.mjs run saha_textile_once_staff_test -- pnpm --filter @saha-textile/api exec vitest run test/once-staff-replica-set.test.ts
 */
const DATABASE = 'saha_textile_once_staff_test';
const TODAY = '2026-11-20';
const MONTH = '2026-11';

describe.skipIf(!canRun())('saves of the attendance, structure and commission pages', { timeout: 90_000 }, () => {
	let copies: [NestFastifyApplication, NestFastifyApplication];
	let person: SignedIn;
	let storeId = '';
	let made = 0;
	let asks = 0;
	const next = () => (made += 1);

	const employee = async (userId: string | null = null): Promise<string> => {
		const write = EmployeeWrite.parse({
			name: `Rina Das ${next()}`,
			locationId: storeId,
			joinedOn: '2026-04-01',
			dateOfBirth: '1990-05-14',
			ptState: '19',
			structure: { basic: 15_000 },
			userId,
		});
		return (await service(copies[0], PayrollService).createEmployee(write, new Date(), owner)).id;
	};

	beforeAll(async () => {
		copies = (await copiesOn(DATABASE, 2)) as typeof copies;
		vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T06:00:00.000Z`) });
		({ storeId } = await oneStore(copies[0], '2026-04-01'));
		const rules = service(copies[0], PayrollRulesService);
		const [builtIn] = (await rules.list()).slice(-1);
		await rules.add(
			PayrollRulesWrite.parse({
				...builtIn,
				from: '2026-04-01',
				// Every working day can be asked for: no holidays, and leave without pay, which has no balance to run out.
				states: builtIn?.states.map((state) => ({
					...state,
					holidays: [],
					leaveTypes: leaveStartFor(state.stateCode) ?? [],
				})),
			}),
			owner,
		);
		await employee(OWNER_ID);
		person = await signIn(copies[0], OWNER_ID);
	}, 300_000);
	afterAll(async () => {
		vi.useRealTimers();
		await getMongoose().connection.dropDatabase();
		await copies[1].close();
		await shutDown(copies[0]);
	});

	const body = (save: { body?: unknown }) => save.body as Record<string, unknown>;
	/** Weeks of three working days, one after the other: no two saves of one person ask for the same day. */
	const day = () => {
		const at = (asks += 1);
		return addDays('2026-11-24', Math.floor(at / 3) * 7 + (at % 3));
	};
	const forDays = () => ({ leaveKey: 'LOP', days: [{ day: day(), part: 'full' }], reason: 'A wedding' });
	const fromTo = () => {
		const on = day();
		return { leaveKey: 'LOP', from: on, to: on, reason: 'A wedding' };
	};
	const cycle = (people: readonly string[], pct = 5) => ({
		from: '2026-12-01',
		reason: 'Annual increment',
		rows: people.map((employeeId) => ({ employeeId, way: { kind: 'percent', pct }, rating: null })),
	});
	const asked = {
		changed: (save: { url: string; body?: unknown }) => ({ ...save, body: { ...body(save), reason: 'Unwell' } }),
		refused: (save: { url: string; body?: unknown }) => ({ ...save, body: { ...body(save), leaveKey: 'XX' } }),
	};

	savesOnce(
		() => ({ copies, person }),
		[
			{
				route: 'POST /admin/attendance/me/leave',
				make: () => ({ url: '/admin/attendance/me/leave', body: fromTo() }),
				...asked,
			},
			{
				route: 'POST /admin/attendance/me/leave/requests',
				make: () => ({ url: '/admin/attendance/me/leave/requests', body: forDays() }),
				...asked,
			},
			{
				route: 'POST /admin/attendance/leave/:employeeId',
				make: async () => ({ url: `/admin/attendance/leave/${await employee()}`, body: fromTo() }),
				...asked,
			},
			{
				route: 'POST /admin/attendance/leave/:employeeId/requests',
				make: async () => ({ url: `/admin/attendance/leave/${await employee()}/requests`, body: forDays() }),
				...asked,
			},
			{
				route: 'POST /admin/attendance/penalties/:employeeId/:month',
				make: async () => ({
					url: `/admin/attendance/penalties/${await employee()}/${MONTH}`,
					body: { kind: 'add', leaveKey: null, days: 0.5, reason: 'Left the counter alone' },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), days: 1 } }),
				refused: (save) => ({ ...save, body: { kind: 'cancel', penaltyId: 'none', reason: 'By mistake' } }),
			},
			{
				route: 'POST /admin/payroll/structures',
				make: () => ({
					url: '/admin/payroll/structures',
					body: {
						name: `Counter staff ${next()}`,
						components: [
							{ head: 'basic', how: 'percent', value: 50 },
							{ head: 'special', how: 'rest', value: 0 },
						],
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), examplePayINR: 25_000 } }),
				refused: (save) => ({ ...save, body: { ...body(save), components: [] } }),
				numbered: true,
			},
			{
				route: 'POST /admin/payroll/employees/:id/revision',
				make: async () => ({
					url: `/admin/payroll/employees/${await employee()}/revision`,
					body: { from: '2026-12-01', reason: 'Annual increment', way: { kind: 'percent', pct: 5 } },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), way: { kind: 'percent', pct: 8 } } }),
				// A cut that starts inside a month is refused.
				refused: (save) => ({
					...save,
					body: { ...body(save), from: '2026-12-15', way: { kind: 'percent', pct: -5 }, agreed: true },
				}),
			},
			{
				route: 'POST /admin/payroll/increments/accept',
				make: async () => ({
					url: '/admin/payroll/increments/accept',
					body: cycle([await employee(), await employee()]),
				}),
			},
			{
				route: 'POST /admin/commission/rule-sets',
				make: () => ({
					url: '/admin/commission/rule-sets',
					body: { name: `Festive ${next()}`, use: 'counter' },
				}),
				changed: (save) => ({ ...save, body: { ...body(save), description: 'For October' } }),
				refused: (save) => ({ ...save, body: { ...body(save), copyFromId: 'crs_unknown' } }),
				numbered: true,
			},
			{
				route: 'POST /admin/commission/exceptions',
				make: () => ({
					url: '/admin/commission/exceptions',
					body: {
						target: { kind: 'designation', designation: `Tailor ${next()}` },
						choice: { kind: 'none' },
					},
				}),
				changed: (save) => ({ ...save, body: { ...body(save), note: 'Paid by the piece' } }),
				refused: (save) => ({ ...save, body: { ...body(save), locationId: 'loc_unknown' } }),
			},
		],
	);

	it('saves every day of a request for leave, or none when one of them was changed meanwhile', async () => {
		const id = await employee();
		const [first, last] = ['2026-12-08', '2026-12-10'];
		const store = new MongoAttendanceDayRepository();
		const save = store.save.bind(store);
		const stopped = vi
			.spyOn(MongoAttendanceDayRepository.prototype, 'save')
			.mockImplementation((saved, version) =>
				saved.day === last ? Promise.reject(new Error('attendance_day_changed')) : save(saved, version),
			);
		const url = `/admin/attendance/leave/${id}/requests`;
		const request = {
			leaveKey: 'LOP',
			days: [first, '2026-12-09', last].map((on) => ({ day: on, part: 'full' })),
			reason: 'A wedding',
		};
		const key = formKey();
		expect((await ask(copies[0], person, { url, body: request, headers: key })).status).toBe(409);
		expect(await store.range(id, first, last)).toEqual([]);
		stopped.mockRestore();
		expect((await ask(copies[0], person, { url, body: request, headers: key })).refusal).toBeNull();
		expect(await store.range(id, first, last)).toHaveLength(3);
	});

	it('accepts the rows of a cycle that failed the first time, and says of a changed one that it was saved', async () => {
		const [one, other] = [await employee(), await employee()];
		const url = '/admin/payroll/increments/accept';
		const key = formKey();
		const send = async (body: unknown) => (await ask(copies[1], person, { url, body, headers: key })).body;
		// The answer to the first one got lost; then a person was added and the first one's rise was changed.
		await send(cycle([one]));
		const kept = await service(copies[0], PayrollService).listEmployees(owner);
		expect(await send(cycle([one, other], 8))).toEqual([
			{ employeeId: one, ok: false, problem: 'once_saved_already_unnumbered' },
			{ employeeId: other, ok: true, problem: null },
		]);
		const now = await service(copies[0], PayrollService).listEmployees(owner);
		const of = (list: typeof now, id: string) => list.find((e) => e.id === id);
		expect(of(now, one)).toEqual(of(kept, one));
		expect(of(now, other)?.salaryHistory).toHaveLength(2);
	});
});
