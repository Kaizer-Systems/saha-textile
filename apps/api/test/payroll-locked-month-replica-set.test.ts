import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { getMongoose, MongoEmployeeRepository } from '@saha-textile/adapters-db-mongo';
import {
	AdvanceGive,
	BookPart,
	EmployeeWrite,
	JournalVoucherWrite,
	OverpaymentSettle,
	PeriodLockWrite,
	StatutoryPaymentWrite,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollAdvancesService } from '../src/payroll/payroll-advances.service';
import { PayrollService } from '../src/payroll/payroll.service';
import { StatutoryPaymentsService } from '../src/payroll/statutory-payments';
import { bootOn, canRun, key, owner, rs, service, shutDown } from './accuracy/boot';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Payroll's money that truly left, or came back, in a month locked since: the true day stays on the payment, and only
 * its entry goes to the first open day, once the person accepted that day. November 2026 is locked on 1 December.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_payroll_locked_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/payroll-locked-month-replica-set.test.ts
 */
const DATABASE = 'saha_textile_payroll_locked_test';
const START = '2026-11-01';
const TODAY = '2026-12-01';

describe.skipIf(!canRun())('a payroll payment of a locked month', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const payroll = () => service(app, PayrollService);
	const ledger = () => service(app, LedgerService);
	const hdfc = async (on: string) => ((await ledger().balances(on, owner))[shop.bankId] ?? 0) / 100;
	const vouchers = () => getMongoose().connection.collection('journalVouchers');
	const versionOf = async (id: string) =>
		(await new MongoEmployeeRepository().list()).find((one) => one.id === id)?.version ?? 0;
	const hire = async (name: string) =>
		(
			await payroll().createEmployee(
				EmployeeWrite.parse({
					name,
					locationId: shop.storeId,
					joinedOn: START,
					pfOn: false,
					esiOn: false,
					structure: { basic: 10_000, special: 10_000 },
				}),
			)
		).id;
	const step = async (to: 'approved' | 'posted' | 'paid', over: Record<string, unknown> = {}) => {
		const { version } = (await payroll().getRun('2026-11')) as { version: number };
		return payroll().step('2026-11', { to, bankLedgerId: null, paidOn: null, version, ...over }, owner);
	};
	/** Refused with 1 December to offer and nothing posted, another day too; taken with it, and dated there. */
	const booksOnTheFirst = async (trueDay: string, send: (bookOn?: string) => Promise<unknown>) => {
		const before = (await vouchers().find().toArray()).map((entry) => entry._id);
		for (const bookOn of [undefined, '2026-12-02'])
			await expect(send(bookOn)).rejects.toMatchObject({
				response: {
					issues: [{ code: 'voucher_problem:period_locked', params: { bookOn: TODAY } }],
				},
			});
		expect(await vouchers().countDocuments()).toBe(before.length);
		await send(TODAY);
		const posted = await vouchers()
			.find({ _id: { $nin: before } })
			.toArray();
		expect(posted.map((entry) => [entry['date'], entry['ownDate']])).toEqual([[TODAY, trueDay]]);
		await shop.trial(TODAY);
	};

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
		await hire('Asha Das');
		const { ledgers } = await ledger().chart();
		const capital = ledgers.find((row) => /capital/i.test(row.name))?.id ?? '';
		// ₹1,00,000 put in by the partners.
		await ledger().postByHand(
			JournalVoucherWrite.parse({
				idempotencyKey: key(),
				kind: 'receipt',
				date: START,
				narration: 'Money put in',
				lines: [
					{ ledgerId: shop.bankId, locationId: shop.storeId, debitPaise: rs(100_000) },
					{ ledgerId: capital, locationId: shop.storeId, creditPaise: rs(100_000) },
				],
			}),
			owner,
		);
		const attendance = service(app, AttendanceDaysService);
		for (let n = 1; n <= 30; n += 1)
			await attendance.markEveryone(owner, shop.storeId, `2026-11-${String(n).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, '2026-11');
		await payroll().prepare('2026-11');
		await step('approved');
		await step('posted');
		await ledger().lockPeriods(
			PeriodLockWrite.parse({
				months: ['2026-11'],
				parts: [...BookPart.options],
				reason: 'November is settled',
				state: 'locked',
			}),
			owner,
		);
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		await shutDown(app);
	});

	it('salary and professional tax paid on 30 November', async () => {
		await booksOnTheFirst('2026-11-30', (bookOn) =>
			step('paid', { bankLedgerId: shop.bankId, paidOn: '2026-11-30', bookOn }),
		);
		expect(await payroll().getRun('2026-11')).toMatchObject({ status: 'paid', paidOn: '2026-11-30' });
		await booksOnTheFirst('2026-11-30', (bookOn) =>
			service(app, StatutoryPaymentsService).pay(
				'pt',
				'2026-11',
				StatutoryPaymentWrite.parse({
					paidOn: '2026-11-30',
					reference: 'GRN-1',
					amountINR: 130,
					paidFromLedgerId: shop.bankId,
					bookOn,
				}),
				owner,
			),
		);
		// ₹20,000 less ₹130 of professional tax to Asha, and the ₹130 to the State: November's bank stays as it was locked.
		expect([await hdfc('2026-11-30'), await hdfc(TODAY)]).toEqual([100_000, 80_000]);
	});

	it('an advance given on 12 November, and paid back on the 28th by someone who left', async () => {
		const bina = await hire('Bina Roy');
		const advances = service(app, PayrollAdvancesService);
		await booksOnTheFirst('2026-11-12', async (bookOn) =>
			advances.give(
				bina,
				AdvanceGive.parse({
					amountINR: 3_000,
					perMonthINR: 500,
					givenOn: '2026-11-12',
					ledgerId: shop.bankId,
					version: await versionOf(bina),
					bookOn,
				}),
				owner,
			),
		);
		expect((await advances.schedule(bina)).given[0]?.givenOn).toBe('2026-11-12');
		expect(await hdfc(TODAY)).toBe(77_000);
		await getMongoose()
			.connection.collection('employees')
			.updateOne({ _id: bina as never }, { $set: { leftOn: '2026-11-30' } });
		await booksOnTheFirst('2026-11-28', async (bookOn) =>
			advances.settleOverpayment(
				bina,
				OverpaymentSettle.parse({
					how: 'collected',
					amountINR: 3_000,
					on: '2026-11-28',
					ledgerId: shop.bankId,
					reason: 'Paid back on leaving',
					version: await versionOf(bina),
					bookOn,
				}),
				owner,
			),
		);
		expect([await hdfc('2026-11-30'), await hdfc(TODAY)]).toEqual([100_000, 80_000]);
	});
});
