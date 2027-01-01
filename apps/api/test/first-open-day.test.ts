import type { BankAccount, ExpenseClaim, GstReturnDraft, PeriodLock } from '@saha-textile/contracts';
import { setOff } from '@saha-textile/core-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BanksService } from '../src/banks/banks.service';
import { ClaimsService } from '../src/cash/claims.service';
import { GstLocations } from '../src/gst/gst-locations';
import { GstSetOffService } from '../src/gst/gst-set-off.service';
import { accountant, administrator, ledgerBench, lock, refusal } from './api-books-ledger';
import { dayChecks } from './day-checks';

/**
 * A step whose own month is shut for its part of the books, on the real ledger: money moved between banks and a GST
 * payment are refused with the first open day to offer, and post on it once it is accepted, the document keeping its
 * true day; a staff claim, whose approver is asked nothing about the books, goes there by itself.
 */

const today = (day: string) => vi.setSystemTime(new Date(`${day}T06:30:00.000Z`));
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T06:30:00.000Z') }));
afterEach(() => void vi.useRealTimers());

const tx = { withTransaction: (work: (context: object) => Promise<unknown>) => work({ session: 'tx' }) } as never;
const SHOP = { id: 'loc_shop', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' };
const extra = (id: string, groupId: string, roles: string[] = []) => ({
	id,
	groupId,
	roles,
	name: id.slice(4),
	active: true,
	handPosting: true,
});
const paise = (lines: readonly { ledgerId: string; debitPaise: number; creditPaise: number }[]) =>
	Object.fromEntries(lines.map((line) => [line.ledgerId, line.debitPaise - line.creditPaise]));

function books(locks: PeriodLock[], profile?: Record<string, unknown>) {
	const bench = ledgerBench({ locks, ...(profile ? { profile } : {}) });
	bench.ledgers.push(
		extra('led_sbi', 'g_bank'),
		extra('led_cgst_out', 'g_tax', ['output_cgst']),
		extra('led_sgst_out', 'g_tax', ['output_sgst']),
		extra('led_comp', 'g_costs', ['composition_tax']),
		extra('led_comp_due', 'g_tax', ['composition_tax_payable']),
		extra('led_staff_due', 'g_owed', ['employee_payable']),
	);
	return bench;
}

describe('money moved between two banks in a shut month', () => {
	const account = (id: string, ledgerId: string): BankAccount =>
		({
			id,
			ledgerId,
			shortName: id,
			active: true,
			locationId: 'loc_shop',
			locationIds: [],
		}) as unknown as BankAccount;
	const banks = (locks: PeriodLock[]) => {
		const bench = books(locks);
		const accounts = [account('HDFC', 'led_bank'), account('SBI', 'led_sbi')];
		const service = new BanksService(
			{ get: async (id: string) => accounts.find((a) => a.id === id) ?? null } as never,
			{} as never,
			{} as never,
			tx,
			{ list: async () => [SHOP] } as never,
			bench.service,
			{} as never,
			{} as never,
		);
		return { bench, service };
	};
	const write = (over: Record<string, unknown> = {}) =>
		({
			fromId: 'HDFC',
			toId: 'SBI',
			amountPaise: 50_000_00,
			date: '2026-11-28',
			reference: '',
			note: '',
			requestKey: 'bank-transfer-1',
			...over,
		}) as never;

	it('is offered 1 December for 28 November, moves there once accepted, and answers a second press with it', async () => {
		const { bench, service } = banks([lock('2026-11', 'bank', 'locked')]);
		expect(await refusal(service.transfer(write(), accountant))).toEqual([
			'voucher_problem:period_locked',
			{ bookOn: '2026-12-01' },
		]);
		// Another day than the one offered is not taken: it is offered again.
		expect(await refusal(service.transfer(write({ bookOn: '2026-12-05' }), accountant))).toEqual([
			'voucher_problem:period_locked',
			{ bookOn: '2026-12-01' },
		]);
		expect(bench.vouchers).toEqual([]);

		const booked = await service.transfer(write({ bookOn: '2026-12-01' }), accountant);
		expect(booked).toMatchObject({ date: '2026-12-01', ownDate: '2026-11-28', kind: 'contra' });
		expect(booked.narration).toContain('dated 2026-11-28, booked on the first open day');
		expect(paise(booked.lines)).toEqual({ led_sbi: 50_000_00, led_bank: -50_000_00 });

		for (const again of [write({ bookOn: '2026-12-01' }), write()])
			expect(await service.transfer(again, accountant)).toMatchObject({ id: booked.id });
		expect(bench.vouchers).toHaveLength(1);
		// The same key for another day is a changed form, never answered as if it were this one.
		expect(await refusal(service.transfer(write({ date: '2026-12-01' }), accountant))).toEqual([
			'bank_transfer_already_booked',
			{ number: booked.number },
		]);
	});

	it('keeps its own day for a person who may post into a month closed for staff', async () => {
		const { service } = banks([lock('2026-11', 'bank', 'closed_for_staff')]);
		expect(await refusal(service.transfer(write(), accountant))).toEqual([
			'voucher_problem:period_closed_for_staff',
			{ bookOn: '2026-12-01' },
		]);
		const booked = await service.transfer(write(), administrator);
		expect([booked.date, booked.ownDate]).toEqual(['2026-11-28', undefined]);
	});
});

describe('GST paid in a shut month', () => {
	const none = { igst: 0, cgst: 0, sgst: 0 };
	const draft = (over: Partial<GstReturnDraft> = {}): GstReturnDraft =>
		({
			id: 'gsr_1',
			gstRegistrationId: 'reg_wb',
			gstin: '19DBYPS6736R1ZZ',
			returnType: 'GSTR-3B',
			month: '2026-11',
			status: 'approved',
			// Output CGST and SGST of ₹25 each against credit of ₹9 each: ₹16 each is paid by challan.
			setOff: {
				...setOff({ igst: 0, cgst: 2_500, sgst: 2_500 }, { igst: 0, cgst: 900, sgst: 900 }),
				reverseChargeCash: none,
			},
			setOffVoucherId: null,
			challanVoucherId: null,
			version: 3,
			...over,
		}) as GstReturnDraft;
	const payments = (locks: PeriodLock[], of: GstReturnDraft) => {
		const bench = books(locks);
		const service = new GstSetOffService(
			{ get: async () => of } as never,
			{ save: async (next: GstReturnDraft) => next } as never,
			{ get: async () => ({ id: 'bank_1', ledgerId: 'led_bank' }) } as never,
			new GstLocations(
				{ list: async () => [{ ...SHOP, gstRegistrationId: 'reg_wb' }] } as never,
				{ get: async () => null } as never,
				{ findRegistrationByGstin: async () => null },
			),
			tx,
			bench.service,
			dayChecks(),
		);
		return { bench, service };
	};
	const write = (over: Record<string, unknown> = {}) =>
		({ bankAccountId: 'bank_1', paidOn: '2026-12-18', challan: 'CPIN26120001', version: 3, ...over }) as never;

	it('books the set-off and the challan together on the day accepted, and the challan keeps the day it was paid', async () => {
		today('2027-01-05');
		const { bench, service } = payments([lock('2026-12', 'journal', 'locked')], draft());
		expect(await refusal(service.post('gsr_1', write(), accountant))).toEqual([
			'voucher_problem:period_locked',
			{ bookOn: '2027-01-01' },
		]);
		const paid = await service.post('gsr_1', write({ bookOn: '2027-01-01' }), accountant);
		expect(bench.vouchers.map((v) => [v.source?.type, v.date, v.ownDate, paise(v.lines)])).toEqual([
			[
				'gstSetOff',
				'2027-01-01',
				'2026-12-18',
				{ led_cgst_out: 900, led_sgst_out: 900, led_cgst_in: -900, led_sgst_in: -900 },
			],
			['gstChallan', '2027-01-01', '2026-12-18', { led_cgst_out: 1_600, led_sgst_out: 1_600, led_bank: -3_200 }],
		]);
		expect(paid.challan).toMatchObject({ paidOn: '2026-12-18', amountPaise: 3_200 });
	});

	it('moves only the composition tax of a quarter whose last month is shut; its challan is paid on its own day', async () => {
		today('2027-01-15');
		const cash = { igst: 0, cgst: 5_000, sgst: 5_000 };
		const { bench, service } = payments(
			[lock('2026-12', 'journal', 'locked')],
			draft({
				returnType: 'CMP-08',
				month: '2026-12',
				setOff: { ...setOff(cash, none), reverseChargeCash: none },
			}),
		);
		vi.spyOn(bench.service, 'ensureRoleLedger').mockImplementation(async (role) =>
			role === 'composition_tax' ? 'led_comp' : 'led_comp_due',
		);
		expect(await refusal(service.post('gsr_1', write({ paidOn: '2027-01-15' }), accountant))).toEqual([
			'voucher_problem:period_locked',
			{ bookOn: '2027-01-01' },
		]);
		await service.post('gsr_1', write({ paidOn: '2027-01-15', bookOn: '2027-01-01' }), accountant);
		expect(bench.vouchers.map((v) => [v.source?.type, v.date, v.ownDate, paise(v.lines)])).toEqual([
			['compositionTax', '2027-01-01', '2026-12-31', { led_comp: 10_000, led_comp_due: -10_000 }],
			['gstChallan', '2027-01-15', undefined, { led_comp_due: 10_000, led_bank: -10_000 }],
		]);
	});
});

describe('a staff claim is a cost of the day it was spent (Q10)', () => {
	const claims = (
		over: Partial<ExpenseClaim> = {},
		options: { locks?: PeriodLock[]; start?: string | null } = {},
	) => {
		const bench = books(options.locks ?? []);
		let row = {
			id: 'ec_1',
			number: 'EC/26-27/000009',
			staffUserId: 'adm_priya',
			staffName: 'Priya',
			locationId: 'loc_shop',
			headLedgerId: 'led_rent',
			headName: 'Local conveyance',
			amountPaise: 600_00,
			spentOn: '2027-03-28',
			status: 'waiting',
			payBack: null,
			version: 0,
			...over,
		} as unknown as ExpenseClaim;
		const service = new ClaimsService(
			{
				claim: async () => row,
				saveClaim: async (next: ExpenseClaim, version: number) => (row = { ...next, version: version + 1 }),
			} as never,
			tx,
			{ list: async () => [SHOP] } as never,
			{} as never,
			{ access: async () => ({ userId: 'adm_ca', all: true, manager: true, locationIds: [] }) } as never,
			bench.service,
			{} as never,
			{ append: async () => undefined } as never,
			null,
			{ employeeOf: async () => ({ id: 'emp_priya', leftOn: null }) } as never,
			null,
			null,
			options.start === undefined
				? null
				: { getProfile: async () => (options.start ? ({ booksStartOn: options.start } as never) : null) },
		);
		const approve = (payBack: 'salary' | 'bank', version = 0) =>
			service.decide(
				'ec_1',
				{ decision: 'approve', payBack, payBoxId: null, bankLedgerId: 'led_bank', version } as never,
				accountant,
			);
		const posted = () => bench.vouchers.map((v) => [v.source?.type, v.date, v.ownDate, paise(v.lines)]);
		return { approve, posted, vouchers: bench.vouchers };
	};
	const cost = { led_rent: 600_00, led_staff_due: -600_00 };
	const back = { led_staff_due: 600_00, led_bank: -600_00 };

	it('₹600 of 28 March, approved on 5 April and paid on 6 April: the cost is last year’s, the payment this year’s', async () => {
		today('2027-04-05');
		const s = claims({}, { start: '2026-04-01' });
		await s.approve('salary');
		expect(s.posted()).toEqual([['expenseClaim', '2027-03-28', undefined, cost]]);
		today('2027-04-06');
		expect(await s.approve('bank', 1)).toMatchObject({ status: 'paid' });
		expect(s.posted()).toEqual([
			['expenseClaim', '2027-03-28', undefined, cost],
			['expenseClaimPayment', '2027-04-06', undefined, back],
		]);
	});

	it('with March locked it goes to 1 April by itself, its own day kept in the entry', async () => {
		today('2027-04-05');
		const s = claims({}, { locks: [lock('2027-03', 'journal', 'locked')] });
		await s.approve('bank');
		expect(s.posted()).toEqual([
			['expenseClaim', '2027-04-01', '2027-03-28', cost],
			['expenseClaimPayment', '2027-04-05', undefined, back],
		]);
		expect(s.vouchers[0]?.narration).toContain('dated 2027-03-28, booked on the first open day');
	});

	it.each([
		['spent before the books start: their first day', '2026-03-20', '2026-04-01', '2026-04-01'],
		['spent on their first day', '2026-04-01', '2026-04-01', '2026-04-01'],
		['with no first day set', '2026-03-20', null, '2026-03-20'],
		['dated after today, saved before that was refused: today', '2027-04-20', '2026-04-01', '2027-04-05'],
	])('%s', async (_case, spentOn, start, bookedOn) => {
		today('2027-04-05');
		const s = claims({ spentOn }, { start });
		await s.approve('salary');
		expect(s.posted()).toEqual([['expenseClaim', bookedOn, undefined, cost]]);
	});
});
