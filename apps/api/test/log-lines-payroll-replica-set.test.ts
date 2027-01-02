import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AuditLogModel } from '@saha-textile/adapters-db-mongo';
import {
	EmployeeEdit,
	EmployeeWrite,
	JournalVoucherWrite,
	PayslipEditsInput,
	SalaryTemplateWrite,
	StatutoryPaymentUndo,
	StatutoryPaymentWrite,
	type Employee,
} from '@saha-textile/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { LedgerService } from '../src/ledger/ledger.service';
import { AttendanceDaysService } from '../src/payroll/attendance-days';
import { PayrollService } from '../src/payroll/payroll.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { SalaryTemplatesService } from '../src/payroll/salary-templates.service';
import { StatutoryPaymentsService } from '../src/payroll/statutory-payments';
import { addStaff, bootOn, canRun, key, OWNER_ID, owner, rs, service, shutDown } from './accuracy/boot';
import { oneWithItsLine } from './accuracy/line-with-step';
import { TwoAccounts } from './accuracy/two-accounts';

/**
 * Payroll's steps and their lines in the edit log are saved together, on the whole API and the replica set
 * (`oneWithItsLine`): a State's tax paid and that payment undone, an employee's pay from before the books, the login
 * linked to them, a salary structure, and a payslip edited.
 *
 *   MONGODB_URI=... MONGODB_DB_NAME=saha_textile_log_lines_payroll_test RUN_DB_IT=1 pnpm --filter @saha-textile/api exec vitest run test/log-lines-payroll-replica-set.test.ts
 */
const DATABASE = 'saha_textile_log_lines_payroll_test';
const START = '2026-11-01';
const TODAY = '2026-12-01';

describe.skipIf(!canRun())('a payroll step and its line in the edit log', { timeout: 90_000 }, () => {
	let app: NestFastifyApplication;
	let shop: TwoAccounts;
	const payroll = () => service(app, PayrollService);
	const person = (over: Record<string, unknown> = {}) =>
		EmployeeWrite.parse({
			name: 'Asha Das',
			locationId: shop.storeId,
			joinedOn: '2026-10-01',
			pfOn: false,
			esiOn: false,
			structure: { basic: 10_000, special: 10_000 },
			...over,
		});

	beforeAll(async () => {
		app = await bootOn(DATABASE);
		vi.useFakeTimers({ toFake: ['Date'] });
		shop = new TwoAccounts(app);
		await shop.setUp(START, TODAY);
		await shop.switches({ tax_invoices: true, business_accounts: true, payroll: true });
	}, 240_000);
	afterAll(async () => {
		vi.useRealTimers();
		vi.restoreAllMocks();
		await shutDown(app);
	});

	it('a State’s tax paid, and the payment undone', async () => {
		await payroll().createEmployee(person());
		const { ledgers } = await service(app, LedgerService).chart();
		const capital = ledgers.find((row) => /capital/i.test(row.name))?.id ?? '';
		await service(app, LedgerService).postByHand(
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
		for (const to of ['approved', 'posted'] as const) {
			const { version } = (await payroll().getRun('2026-11')) as { version: number };
			await payroll().step('2026-11', { to, bankLedgerId: null, paidOn: null, version }, owner);
		}
		const statutory = service(app, StatutoryPaymentsService);
		const write = StatutoryPaymentWrite.parse({
			paidOn: TODAY,
			reference: 'GRN-1',
			amountINR: 130,
			paidFromLedgerId: shop.bankId,
		});
		const { done, line } = await oneWithItsLine('statutory.payment.record', () =>
			statutory.pay('pt', '2026-11', write, owner),
		);
		expect(done).toMatchObject({ status: 'filed', paidPaise: rs(130) });
		expect(line).toMatchObject({
			actorUserId: OWNER_ID,
			entityType: 'statutoryPayment',
			entityId: 'pt:2026-11:19:GRN-1',
			diffs: [{ field: 'amount', before: null, after: 130 }],
			metadata: { voucherId: expect.stringMatching(/^jv_/) },
		});
		// The same challan pressed again owes nothing more: refused, and no line.
		await expect(statutory.pay('pt', '2026-11', write, owner)).rejects.toThrow();
		expect(await AuditLogModel.countDocuments({ action: 'statutory.payment.record' })).toBe(1);
		const undo = StatutoryPaymentUndo.parse({ reference: 'GRN-1', reason: 'Wrong bank' });
		const undone = await oneWithItsLine('statutory.payment.undo', () =>
			statutory.undoPayment('pt', '2026-11', undo, owner),
		);
		expect(undone.line).toMatchObject({
			entityId: 'statutoryPayment:pt:2026-11:19:GRN-1',
			metadata: { reason: 'Wrong bank', on: TODAY, amountPaise: rs(130), voucherId: line.metadata['voucherId'] },
		});
	});

	it('pay from before the books, and the login of an employee', async () => {
		await addStaff(app, 'adm_rina', 'Rina Das', ['attendance.use'], [shop.storeId]);
		const made = await payroll().createEmployee(person({ name: 'Rina Das' }));
		const save = (now: Employee, over: Record<string, unknown>) =>
			payroll().updateEmployee(
				made.id,
				EmployeeEdit.parse({ ...person({ name: 'Rina Das' }), ...over, version: now.version }),
				new Date(),
				owner,
			);
		const openingPay = [
			{
				year: '2026-27',
				note: 'The old payroll, October',
				months: [
					{
						month: '2026-10',
						paidDays: 31,
						heads: { basic: 10_000, da: 0, hra: 0, special: 10_000, conveyance: 0, other: 0 },
						pfINR: 0,
						esiINR: 0,
						ptINR: 130,
						tdsINR: 0,
						bonusWagesINR: 7_000,
						bonusProvidedINR: 583,
					},
				],
			},
		];
		const paid = await oneWithItsLine('payroll.opening_pay.saved', () => save(made, { openingPay }));
		expect(paid.line).toMatchObject({
			actorUserId: OWNER_ID,
			entityId: made.id,
			diffs: [{ field: 'openingPay', before: null, after: { months: 1, grossPaise: rs(20_000), tdsPaise: 0 } }],
			metadata: { year: '2026-27', reason: 'The old payroll, October' },
		});
		const linked = await oneWithItsLine('payroll.employee.login', () => save(paid.done, { userId: 'adm_rina' }));
		expect(linked.done.userId).toBe('adm_rina');
		expect(linked.line).toMatchObject({
			actorUserId: OWNER_ID,
			targetUserId: 'adm_rina',
			entityId: made.id,
			diffs: [{ field: 'userId', before: null, after: 'adm_rina' }],
			metadata: { name: 'Rina Das' },
		});
	});

	it('a salary structure added and changed', async () => {
		const templates = service(app, SalaryTemplatesService);
		const write = SalaryTemplateWrite.parse({
			name: 'Counter staff',
			components: [
				{ head: 'basic', how: 'percent', value: 50 },
				{ head: 'special', how: 'rest', value: 0 },
			],
			examplePayINR: 20_000,
		});
		const { done: made, line } = await oneWithItsLine('payroll.structure.add', () =>
			templates.create(write, owner),
		);
		expect(line).toMatchObject({
			actorUserId: OWNER_ID,
			entityType: 'salaryTemplate',
			entityId: made.id,
			metadata: { name: 'Counter staff' },
		});
		const changed = await oneWithItsLine('payroll.structure.change', () =>
			templates.update(made.id, { ...write, name: 'Shop staff', version: made.version }, owner),
		);
		expect(changed.line.diffs).toEqual([{ field: 'name', before: 'Counter staff', after: 'Shop staff' }]);
	});

	it('a payslip edited on a draft', async () => {
		const asha = await payroll().createEmployee(person({ name: 'Asha Sen' }));
		// November is posted by now: the draft is December's, made once that month is over.
		vi.setSystemTime(new Date('2027-01-01T06:30:00.000Z'));
		const attendance = service(app, AttendanceDaysService);
		for (let day = 1; day <= 31; day += 1)
			await attendance.markEveryone(owner, shop.storeId, `2026-12-${String(day).padStart(2, '0')}`, {
				status: 'present',
				reason: 'Full attendance',
			});
		await attendance.lock(owner, '2026-12');
		const { version } = await payroll().prepare('2026-12');
		const edits = PayslipEditsInput.parse({ heads: { special: rs(12_000) }, reasons: { special: 'Agreed' } });
		const { done, line } = await oneWithItsLine('payroll.payslip.edit', () =>
			service(app, PayslipEditsService).edit('2026-12', asha.id, { ...edits, version }, owner),
		);
		expect(line).toMatchObject({
			actorUserId: OWNER_ID,
			entityId: done.id,
			metadata: { employeeId: asha.id, lines: ['special'], reasons: { special: 'Agreed' } },
		});
		const row = done.rows.find((each) => each.employeeId === asha.id);
		expect(row?.netPaise).toBe((line.metadata as { netAfterPaise: number }).netAfterPaise);
	});
});
