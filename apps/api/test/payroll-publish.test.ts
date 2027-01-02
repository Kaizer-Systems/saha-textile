import {
	type AuditLog,
	type Employee,
	PayslipEditsInput,
	type PayrollRun,
	type PayrollStep,
} from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { BUILT_IN_PAYROLL_RULES, rulesOf } from '../src/payroll/payroll-rules.service';
import { PayslipEditsService } from '../src/payroll/payslip-edits';
import { SalaryRevisionsService } from '../src/payroll/salary-revisions';
import { dateRulesOver } from './date-rules-memory';
import { editsAsRead } from './edit-as-read';
import { HEAD, countedBooks, memoryStores, payrollDesk, person, sheetOf } from './payroll-desk';

/**
 * Publish (brief 26 PE1, PE4) on the server: Approve and Post are two requests, so the approval that is part of a
 * Publish asks first whether the month can be posted at all, and keeps the answer about the new figures for the
 * posting, whoever makes it and whenever it comes.
 *
 * Asha's salary is ₹20,000 a month, basic ₹10,000; November's payslip is edited to a basic of ₹12,000.
 */
const MONTH = '2026-11';
/** Half past eleven at night on 29 November in India, one minute past midnight on the 30th, and a week later. */
const DAY_BEFORE = new Date('2026-11-29T18:00:00.000Z');
const LAST_DAY = new Date('2026-11-29T18:31:00.000Z');
const LATER = new Date('2026-12-07T06:00:00.000Z');
const ASHA = person('emp_asha');
const BINA = person('emp_bina', { locationId: 'loc_shop' });
const may = (userId: string, ...permissions: string[]) => ({ userId, permissions }) as never;
const refusedWith = (code: string, status = 400) => ({ status, response: { issues: [{ code }] } });

async function edited() {
	const stores = memoryStores([ASHA, BINA], [sheetOf(MONTH, [ASHA, BINA])]);
	const books = countedBooks();
	const rules = { forMonth: async () => rulesOf(BUILT_IN_PAYROLL_RULES) };
	const audit = { append: vi.fn(async (entry: AuditLog) => entry) };
	const locations = { list: async () => [{ id: 'loc_bar', stateCode: '19' }] };
	const dates = dateRulesOver();
	const revisions = new SalaryRevisionsService(
		stores.employees,
		{ get: async () => null },
		rules as never,
		stores.runs,
		locations as never,
		audit,
		...([null, null, null, null, null] as const),
		dates,
	);
	const edits = new PayslipEditsService(stores.runs, stores.employees, rules as never, audit, revisions);
	const keep = vi.spyOn(edits, 'keep');
	const desk = (kept: unknown = edits) =>
		payrollDesk({ stores, books, more: [null, null, null, null, null, null, null, null, dates, null, kept] });
	const payroll = desk();
	await payroll.prepare(MONTH, DAY_BEFORE);
	const edit = editsAsRead(edits, stores.runs).edit;
	await edit(MONTH, ASHA.id, PayslipEditsInput.parse({ heads: { basic: 1_200_000 } }), HEAD, DAY_BEFORE);
	const run = async () => (await stores.runs.get(MONTH)) as PayrollRun;
	const send = async (write: Partial<PayrollStep> & Pick<PayrollStep, 'to'>, now: Date, who = HEAD, by = payroll) =>
		by.step(MONTH, { bankLedgerId: null, paidOn: null, version: (await run()).version, ...write }, who, now);
	const publish = (keepFigures: string[], now: Date, who = HEAD) =>
		send({ to: 'approved', publish: { keepFigures } }, now, who);
	/** Asha's basic pay as her record holds it now, and who accepted it from which day. */
	const salary = async () => {
		const e = (await stores.employees.get(ASHA.id)) as Employee;
		const last = e.salaryHistory?.at(-1);
		return { basic: e.structure.basic, from: last?.from, by: last?.acceptedBy };
	};
	return { stores, books, payroll, desk, edit, keep, run, send, publish, salary };
}
const AS_BEFORE = { basic: 10_000, from: undefined, by: undefined };
const KEPT = { basic: 12_000, from: '2026-12-01', by: 'adm_head' };

describe('Publish before the month can be posted', () => {
	it('approves nothing the day before the month’s last day, and says so when the run is read', async () => {
		const { books, payroll, run, publish, salary } = await edited();
		await expect(publish([ASHA.id], DAY_BEFORE)).rejects.toMatchObject({
			status: 400,
			response: { issues: [{ code: 'payroll_month_not_over', params: { month: MONTH } }] },
		});
		expect(await run()).toMatchObject({ status: 'draft', approvedBy: null });
		expect((await run()).keepFigures).toBeUndefined();
		expect([books.entries.size, await salary()]).toEqual([0, AS_BEFORE]);
		expect((await payroll.getRun(MONTH, HEAD, DAY_BEFORE))?.postHold).toEqual({
			code: 'payroll_month_not_over',
			params: { month: MONTH },
		});
		expect((await payroll.getRun(MONTH, HEAD, LAST_DAY))?.postHold).toBeNull();
	});

	it('leaves Approve alone as it was: a run may be approved before that day, and waits', async () => {
		const { payroll, run, send } = await edited();
		await send({ to: 'approved' }, DAY_BEFORE);
		expect((await run()).status).toBe('approved');
		expect((await payroll.getRun(MONTH, HEAD, DAY_BEFORE))?.postHold).toBeNull();
		await expect(send({ to: 'posted' }, DAY_BEFORE)).rejects.toMatchObject(refusedWith('payroll_month_not_over'));
		expect((await send({ to: 'posted' }, LAST_DAY)).status).toBe('posted');
	});

	it('approves nothing while the books take no entry for that month, asked for the person’s own rights', async () => {
		const { books, payroll, run, publish } = await edited();
		const asked = vi.spyOn(books.ledger, 'postingHold').mockResolvedValue('voucher_problem:period_locked');
		await expect(publish([], LATER)).rejects.toMatchObject(refusedWith('voucher_problem:period_locked'));
		expect(asked).toHaveBeenLastCalledWith('2026-11-30', 'payroll', true, '2026-12-07');
		expect((await run()).status).toBe('draft');
		expect((await payroll.getRun(MONTH, undefined, LATER))?.postHold).toEqual({
			code: 'voucher_problem:period_locked',
			params: {},
		});
		expect(asked).toHaveBeenLastCalledWith('2026-11-30', 'payroll', false, '2026-12-07');
	});

	it('is only for someone who may post, and who may edit payroll when figures are kept', async () => {
		const { run, publish } = await edited();
		const approver = may('adm_ca', 'payroll.approve');
		await expect(publish([], LATER, approver)).rejects.toMatchObject(refusedWith('payroll_payer_only'));
		const payer = may('adm_ca', 'payroll.approve', 'payroll.post');
		await expect(publish([ASHA.id], LATER, payer)).rejects.toMatchObject({ status: 403 });
		expect((await run()).status).toBe('draft');
		await publish([], LATER, payer);
		expect(await run()).toMatchObject({ status: 'approved', approvedBy: 'adm_ca' });
		expect((await run()).keepFigures).toBeUndefined();
	});
});

describe('the answer about the new figures', () => {
	it('is kept with the approval and carried out by Post on the month’s last day, once', async () => {
		const { payroll, keep, run, send, publish, salary } = await edited();
		await publish([ASHA.id], LAST_DAY);
		expect([await run(), await salary()]).toMatchObject([
			{ status: 'approved', keepFigures: [ASHA.id] },
			AS_BEFORE,
		]);
		const posted = await send({ to: 'posted' }, LAST_DAY);
		expect(posted).toMatchObject({
			status: 'posted',
			keepFigures: [],
			kept: [{ employeeId: ASHA.id, ok: true, problem: null }],
		});
		expect(posted.version).toBe((await run()).version);
		expect(await salary()).toEqual(KEPT);
		// The posting undone and made again: the salary is not kept a second time.
		await payroll.undoPosting(MONTH, { reason: 'Wrong day', version: posted.version }, HEAD, LATER);
		expect((await send({ to: 'posted' }, LATER)).kept).toBeUndefined();
		expect(keep).toHaveBeenCalledOnce();
	});

	it('stays when the posting fails, and a later Post by someone else uses it in the approver’s name', async () => {
		const { books, run, send, publish, salary } = await edited();
		await publish([ASHA.id], LAST_DAY);
		vi.spyOn(books.ledger, 'post').mockRejectedValueOnce(new Error('connection lost'));
		await expect(send({ to: 'posted' }, LAST_DAY)).rejects.toThrow('connection lost');
		expect(await run()).toMatchObject({ status: 'approved', keepFigures: [ASHA.id] });
		await send({ to: 'posted' }, LATER, may('adm_cash', 'payroll.post'));
		expect(await salary()).toEqual(KEPT);
		expect((await run()).keepFigures).toEqual([]);
	});

	it('is finished by Mark paid when something stopped it after the posting', async () => {
		const { books, keep, run, send, publish, salary } = await edited();
		await publish([ASHA.id], LAST_DAY);
		keep.mockRejectedValueOnce(new Error('connection lost'));
		await expect(send({ to: 'posted' }, LAST_DAY)).rejects.toThrow('connection lost');
		expect(await run()).toMatchObject({ status: 'posted', keepFigures: [ASHA.id] });
		expect([books.entries.size, await salary()]).toEqual([1, AS_BEFORE]);
		const paid = await send({ to: 'paid', bankLedgerId: 'led_bank', paidOn: '2026-12-07' }, LATER);
		expect(paid).toMatchObject({ status: 'paid', keepFigures: [], kept: [{ ok: true }] });
		expect(await salary()).toEqual(KEPT);
	});

	it('names a person who can’t be kept, and keeps the others’ figures', async () => {
		const { send, publish, salary } = await edited();
		await publish([BINA.id, ASHA.id], LAST_DAY);
		expect((await send({ to: 'posted' }, LAST_DAY)).kept).toEqual([
			{ employeeId: BINA.id, ok: false, problem: 'payroll_row_not_found' },
			{ employeeId: ASHA.id, ok: true, problem: null },
		]);
		expect(await salary()).toEqual(KEPT);
	});

	it('is left to the next step when someone moved the run on meanwhile, and any other fault is passed on', async () => {
		const { stores, keep, run, send, publish } = await edited();
		await publish([ASHA.id], LAST_DAY);
		keep.mockImplementationOnce(async () => {
			const now = await run();
			await stores.runs.save({ ...now, status: 'paid' }, now.version);
			return [];
		});
		expect(await send({ to: 'posted' }, LAST_DAY)).toMatchObject({ status: 'posted', kept: [] });
		expect(await run()).toMatchObject({ status: 'paid', keepFigures: [ASHA.id] });

		const other = await edited();
		await other.publish([ASHA.id], LAST_DAY);
		other.keep.mockImplementationOnce(async () => {
			vi.spyOn(other.stores.runs, 'save').mockRejectedValueOnce(new Error('disk full'));
			return [];
		});
		await expect(other.send({ to: 'posted' }, LAST_DAY)).rejects.toThrow('disk full');
	});

	it('goes back with the posting: undone before it was carried out, a new posting changes no salary by it', async () => {
		const { payroll, keep, run, send, publish, salary } = await edited();
		await publish([ASHA.id], LAST_DAY);
		keep.mockRejectedValueOnce(new Error('connection lost'));
		await expect(send({ to: 'posted' }, LAST_DAY)).rejects.toThrow('connection lost');
		const { version } = await run();
		await payroll.undoPosting(MONTH, { reason: 'Wrong figures', version }, HEAD, LATER);
		expect(await run()).toMatchObject({ status: 'approved', keepFigures: [] });
		expect((await send({ to: 'posted' }, LATER)).kept).toBeUndefined();
		expect(await salary()).toEqual(AS_BEFORE);
	});

	it('can’t outlive its figures: once approved with it, no payslip is edited and no run prepared again', async () => {
		const { payroll, edit, run, publish } = await edited();
		await publish([ASHA.id], LAST_DAY);
		const approved = await run();
		const other = PayslipEditsInput.parse({ heads: { basic: 1_500_000 } });
		await expect(edit(MONTH, ASHA.id, other, HEAD, LAST_DAY)).rejects.toMatchObject(
			refusedWith('payroll_run_approved'),
		);
		await expect(payroll.prepare(MONTH, LAST_DAY)).rejects.toMatchObject(refusedWith('payroll_run_approved'));
		expect(await run()).toEqual(approved);
	});

	it('waits on the run where nothing can keep figures', async () => {
		const { desk, run, send, publish } = await edited();
		await publish([ASHA.id], LAST_DAY);
		await send({ to: 'posted' }, LAST_DAY, HEAD, desk(null));
		expect(await run()).toMatchObject({ status: 'posted', keepFigures: [ASHA.id] });
	});
});
