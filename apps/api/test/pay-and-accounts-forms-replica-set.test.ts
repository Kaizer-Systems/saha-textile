import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { DATA_MIGRATIONS } from '@saha-textile/adapters-db-mongo';
import {
	type AttendanceDay,
	type Business,
	BusinessWrite,
	DayChangeWrite,
	EmployeeWrite,
	type GstOpeningView,
	GstOpeningWrite,
	type IncrementPlan,
	IncrementPlanWrite,
	type MoneyLanding,
	MoneyLandingWrite,
	type PayrollRun,
	PayslipEditsWrite,
	type YearCloseView,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, vi } from 'vitest';

import { CompanyService } from '../src/company/company.service';
import { GstOpeningService } from '../src/gst/gst-opening.service';
import { MoneyLandingService } from '../src/ledger/money-landing';
import { YearCloseService } from '../src/ledger/year-close';
import { BusinessesService } from '../src/orders-setup/businesses.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { IncrementsService } from '../src/payroll/increments';
import { PayrollService } from '../src/payroll/payroll.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { bootOn, canRun, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { eachKeepsTheFirstSave, form } from './accuracy/one-form';
import { oneStore } from './accuracy/one-store';

/**
 * Two people have one form of pay, of the accounts or of a business open. A save goes through only over the copy its form
 * was filled from, on the whole API and the replica set.
 *
 *   RUN_DB_IT=1 with a MONGODB_URI, then pnpm --filter @saha-textile/api exec vitest run test/pay-and-accounts-forms-replica-set.test.ts
 */
const DATABASE = 'saha_textile_pay_and_accounts_forms_test';
const MONTH = '2027-01';
const YEAR = '2026-27';
/** A day the year is over on. */
const AFTER = new Date('2027-04-20T12:00:00+05:30');

describe.skipIf(!canRun())('a form of pay or the accounts two people have open', { timeout: 120_000 }, () => {
	let app: NestFastifyApplication;
	/** The ledgers picked in turn: the bank for an even save, cash for an odd one. */
	let ledgers: [bank: string, cash: string];

	let asha = '';
	let storeId = '';
	let registrationId = '';
	let businessId = '';

	/** What a form opens with, a minute after whatever was saved last: each save has a time of its own. */
	const opened =
		<Opened>(read: () => Promise<Opened>) =>
		() => {
			vi.setSystemTime(Date.now() + 60_000);
			return read();
		};
	const landing = () => service(app, MoneyLandingService);
	const increments = () => service(app, IncrementsService);
	const plan = async () => (await increments().plansList()).find(({ name }) => name === 'Shop staff');
	const credit = () => service(app, GstOpeningService);
	const starts = () => credit().view({ gstRegistrationId: registrationId, month: '2026-04' });
	const attendance = () => service(app, AttendanceDaysService);
	/** Asha's first of February in the location's month; undefined until somebody has saved it. */
	const day = async () => {
		const { people } = await attendance().grid(owner, '2027-02', storeId);
		return people.find(({ employeeId }) => employeeId === asha)?.days.find((one) => one.day === '2027-02-01');
	};
	const businesses = () => service(app, BusinessesService);
	const years = () => service(app, YearCloseService);
	const run = async () => (await service(app, PayrollService).getRun(MONTH, owner)) as PayrollRun;

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		// The RETAIL zone, which every business belongs to until it is given another.
		await DATA_MIGRATIONS.find((row) => row.id.startsWith('0010'))?.up();
		vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-01T12:30:00+05:30') });
		const shop = await oneStore(app, '2026-04-01');
		({ storeId, registrationId } = shop);
		ledgers = [shop.bankId, shop.books.ledgerId('Cash')];
		await service(app, CompanyService).saveFeatures(
			{ payroll: true, business_accounts: true, business_set_off: true },
			OWNER_ID,
			true,
			null,
		);
		const both = BusinessWrite.parse({
			legalName: 'Nila Traders',
			businessType: 'other',
			kind: 'unregistered',
			stateCode: '19',
			registeredAddress: { line: '10 Sample Street', city: 'Kolkata', pin: '700016' },
			sellsToUs: true,
			supplier: { paymentTermsDays: 15, usesItemCodes: false },
			customer: { zoneId: 'zone_retail', creditLimitINR: 0, creditDays: 30 },
		});
		businessId = (await businesses().create(both, OWNER_ID, true, true)).id;
		// January's payroll, a draft.
		const hired = EmployeeWrite.parse({
			name: 'Asha Das',
			locationId: shop.storeId,
			joinedOn: `${MONTH}-01`,
			dateOfBirth: '1990-05-01',
			pfOn: false,
			esiOn: false,
			structure: { basic: 20_000 },
		});
		asha = (await service(app, PayrollService).createEmployee(hired)).id;
		const mark = { status: 'present' as const, reason: 'Full attendance' };
		for (let day = 1; day <= 31; day += 1)
			await attendance().markEveryone(owner, shop.storeId, `${MONTH}-${String(day).padStart(2, '0')}`, mark);
		await attendance().lock(owner, MONTH);
		await service(app, PayrollService).prepare(MONTH);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	eachKeepsTheFirstSave({
		'where money lands': form<MoneyLanding>({
			open: opened(() => landing().get()),
			save: ({ updatedAt, ...choices }, n) =>
				landing().save(
					MoneyLandingWrite.parse({
						...choices,
						cashOnDelivery: ledgers[n % 2],
						expectedUpdatedAt: updatedAt,
					}),
					OWNER_ID,
				),
			now: async () => (await landing().get()).cashOnDelivery,
			value: (n) => ledgers[n % 2],
			older: 'money_landing_changed',
			line: null,
		}),
		// The first save is of a name nobody has saved yet.
		'an increment plan': form<IncrementPlan | undefined>({
			open: opened(plan),
			save: (opened, n) =>
				increments().savePlan(
					IncrementPlanWrite.parse({
						name: 'Shop staff',
						kind: 'percent',
						pct: n,
						expectedUpdatedAt: opened?.updatedAt ?? null,
					}),
				),
			now: async () => (await plan())?.pct,
			value: (n) => n,
			older: 'stale_revision',
			line: null,
		}),
		'a payslip of a draft': form<PayrollRun>({
			open: opened(run),
			save: ({ version }, n) =>
				service(app, PayslipEditsService).edit(
					MONTH,
					asha,
					PayslipEditsWrite.parse({
						heads: { special: rs(n) },
						reasons: { special: 'Agreed' },
						version,
					}),
					owner,
				),
			now: async () => (await run()).rows[0]?.headsPaise?.special,
			value: rs,
			older: 'payroll_run_changed',
			line: 'payroll.payslip.edit',
		}),
		// The first save is of a day nobody has kept yet.
		'a day of attendance': form<AttendanceDay | undefined>({
			open: opened(day),
			save: (found, n) =>
				attendance().change(
					owner,
					asha,
					'2027-02-01',
					DayChangeWrite.parse({
						status: 'absent',
						reason: `Did not come ${n}`,
						version: found?.version ?? null,
					}),
				),
			now: async () => (await day())?.reason,
			value: (n) => `Did not come ${n}`,
			older: 'attendance_day_changed',
			line: 'attendance.day.change',
		}),
		// The first save is of a GSTIN with none recorded.
		'the credit a GSTIN starts from': form<GstOpeningView>({
			open: opened(starts),
			save: ({ record }, n) =>
				credit().record(
					GstOpeningWrite.parse({
						gstRegistrationId: registrationId,
						month: '2026-04',
						basis: 'last_return',
						lastPeriod: '2026-03',
						credit: { igst: 0, cgst: rs(n), sgst: rs(n) },
						toReclaim: { igst: 0, cgst: 0, sgst: 0 },
						expectedUpdatedAt: record?.at ?? null,
					}),
					owner,
				),
			now: async () => (await starts()).record?.credit.cgst,
			value: rs,
			older: 'gst_opening_changed',
			line: 'gst.opening.record',
		}),
		// The first save is of a year nobody has worked on yet.
		'what a year is closed with': form<YearCloseView>({
			open: () => years().view(YEAR),
			save: ({ revision }, n) =>
				years().confirm(
					YEAR,
					{ accruals: true, suspenseNote: `Looked into ${n}`, profitChoice: null, revision },
					owner,
					AFTER,
				),
			now: async () => (await years().view(YEAR)).suspenseNote,
			value: (n) => `Looked into ${n}`,
			older: 'year_close_changed',
			line: null,
		}),
		'the agreement a business is set off under': form<Business>({
			open: () => businesses().get(businessId),
			save: ({ revision }, n) =>
				businesses().setSetOff(
					businessId,
					{
						mode: 'agreement',
						reference: `Letter ${n}`,
						signedOn: '2026-04-01',
						validUntil: null,
						mediaId: 'med_1',
						revision,
					},
					OWNER_ID,
					owner,
				),
			now: async () => {
				const { setOff } = await businesses().get(businessId);
				return setOff.mode === 'agreement' ? setOff.reference : setOff.mode;
			},
			value: (n) => `Letter ${n}`,
			older: 'stale_revision',
			line: 'business.setoff_setting',
		}),
	});
});
