import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose } from '@saha-textile/adapters-db-mongo';
import { EmployeeWrite } from '@saha-textile/contracts';
import { COMMISSION_LEDGERS } from '@saha-textile/core-domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { raceAtOnce } from '../../../scripts/test-support/race.mjs';
import { commissionLedgers } from '../src/commission/commission-ledgers';
import { CompanyService } from '../src/company/company.service';
import { LedgerService } from '../src/ledger/ledger.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PAYROLL_LEDGERS, PayrollService, payrollLedger } from '../src/payroll/payroll.service';
import { type Books, bootOn, canRun, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { oneStore } from './accuracy/one-store';

/**
 * The ledgers payroll and Sales commission make the first time something posts to them, asked for by two at the same
 * moment, through the whole API on a replica set and counted in the database: each stands there once. Made twice, the
 * run owed the salaries on one "Salary payable" and paid them from the other.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_pay_ledgers_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/pay-ledgers-once-replica-set.test.ts
 *
 * Asha's January by hand: ₹20,000, all of it basic, in no PF: professional tax 130, net 19,870.
 */
const DATABASE = 'saha_textile_pay_ledgers_test';
const NAMES = Object.values(PAYROLL_LEDGERS).map(({ name }) => name);

describe.skipIf(!canRun())('a ledger the pay makes for itself', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	let books: Books;
	let bank = '';
	const ledgers = () => service(app, LedgerService);
	/** Every ledger of these names in the database, by its name. */
	const standing = async (names: readonly string[]) => {
		const found = await getMongoose()
			.connection.collection('ledgers')
			.find({ name: { $in: [...names] } }, { projection: { name: 1 } })
			.toArray();
		return found.map(({ name }) => String(name)).sort();
	};
	/** What two got who asked at the same moment. */
	const asked = async <Got>(ask: () => Promise<Got>): Promise<Got[]> =>
		(await raceAtOnce(2, ask)).map((one) => {
			if (!one.ok) throw one.error;
			return one.value;
		});

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T12:30:00+05:30') });
		const made = await oneStore(app, '2027-01-01');
		books = made.books;
		bank = made.bankId;
		await service(app, CompanyService).saveFeatures({ payroll: true }, OWNER_ID, true, null);
		await service(app, PayrollService).createEmployee(
			EmployeeWrite.parse({
				name: 'Asha Das',
				locationId: made.storeId,
				joinedOn: '2027-01-01',
				dateOfBirth: '1990-05-01',
				pfOn: false,
				esiOn: false,
				structure: { basic: 20_000 },
			}),
		);
		const attendance = service(app, AttendanceDaysService);
		for (let day = 1; day <= 31; day += 1)
			await attendance.markEveryone(owner, made.storeId, `2027-01-${String(day).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, '2027-01');
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('is there once after two post the first month at the same moment, and paying clears what was owed', async () => {
		const payroll = service(app, PayrollService);
		await payroll.prepare('2027-01');
		const version = async () => (await payroll.getRun('2027-01', owner))?.version ?? -1;
		const step = async (over: object) =>
			payroll.step(
				'2027-01',
				{ bankLedgerId: null, paidOn: null, version: await version(), ...over } as never,
				owner,
			);
		await step({ to: 'approved', publish: { keepFigures: [] } });
		const post = { to: 'posted' as const, bankLedgerId: null, paidOn: null, version: await version() };
		const ended = await raceAtOnce(2, () => payroll.step('2027-01', post, owner));
		expect(ended.filter(({ ok }) => ok)).toHaveLength(1);
		const names = await standing(NAMES);
		expect(names).toEqual([...new Set(names)]);
		expect(names).toContain('Salary payable');
		expect(await books.trial('2027-01-31')).toEqual({
			'Salaries and wages': rs(20_000),
			'Professional tax payable': rs(-130),
			'Salary payable': rs(-19_870),
		});
		await step({ to: 'paid', bankLedgerId: bank, paidOn: '2027-02-01' });
		expect(await books.trial('2027-02-01')).toEqual({
			'Salaries and wages': rs(20_000),
			'Professional tax payable': rs(-130),
			'HDFC current account': rs(-19_870),
		});
	});

	it.each(Object.keys(PAYROLL_LEDGERS) as (keyof typeof PAYROLL_LEDGERS)[])(
		'%s is the same one for two who ask at the same moment',
		async (which) => {
			const [first, second] = await asked(() => payrollLedger(ledgers(), which, OWNER_ID));
			expect(second).toBe(first);
			expect(await standing([PAYROLL_LEDGERS[which].name])).toEqual([PAYROLL_LEDGERS[which].name]);
		},
	);

	it('is still the same one under another name', async () => {
		const id = await payrollLedger(ledgers(), 'pfPayable', OWNER_ID);
		const ledger = (await ledgers().chart()).ledgers.find((one) => one.id === id);
		const groupId = ledger?.groupId ?? '';
		await ledgers().saveLedger(
			id,
			{ name: 'Provident fund', groupId, active: true, expectedUpdatedAt: null },
			OWNER_ID,
		);
		expect(await payrollLedger(ledgers(), 'pfPayable', OWNER_ID)).toBe(id);
		expect(await standing(['PF payable'])).toEqual([]);
	});

	it('commission’s two are the same for two who ask at the same moment', async () => {
		const names = Object.values(COMMISSION_LEDGERS).map(({ name }) => name);
		expect(await standing(names)).toEqual([]);
		const [first, second] = await asked(() => commissionLedgers(ledgers(), OWNER_ID));
		expect(second).toEqual(first);
		expect(await standing(names)).toEqual([...names].sort());
	});
});
