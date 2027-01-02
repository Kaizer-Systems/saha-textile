import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { StatutoryReturn } from '@saha-textile/contracts';
import { TDS_DUE_DATES } from '@saha-textile/core-domain';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { payrollLedger } from '../src/payroll/payroll.service';
import {
	StatutoryDuesController,
	StatutoryDuesService,
	StatutoryPaymentsController,
	StatutoryPaymentsService,
} from '../src/payroll/statutory-payments';
import { dateRulesOver, refusedDay } from './date-rules-memory';

/**
 * Audit fixes F-19, V-06 and V-20 (12 Dec 2026): paying PF, ESI, professional tax and the welfare fund clears their
 * payables from a bank (interest and damages on their own ledgers) and marks the return filed; the employees' PF and
 * ESI paid late make the s.36(1)(va) list; one list brings every statutory due day to the owner, with a missing TAN.
 */

const code = (error: unknown) => (error as { response?: { message?: string } }).response?.message;
/** An accountant: a challan paid more than a week ago is theirs to enter. */
const ca = { userId: 'adm_ca', permissions: ['payroll.post', 'accounts.post'] } as never;
/** The owner, who may also post in a month whose books are closed. */
const owner = { userId: 'adm_owner', permissions: ['payroll.post', 'accounts.post', 'accounts.lock'] } as never;
const NOW = new Date('2027-01-20T06:00:00.000Z');

const ret = (over: Partial<StatutoryReturn>): StatutoryReturn => ({
	kind: 'pf',
	stateCode: null,
	period: '2026-11',
	periodTo: '2026-11',
	due: '2026-12-15',
	amountPaise: 642_200,
	status: 'ready',
	filedOn: null,
	reference: '',
	paidOn: null,
	paymentReference: '',
	paidLate: false,
	...over,
});
const RETURNS: StatutoryReturn[] = [
	ret({}),
	ret({ kind: 'esi', amountPaise: 76_500, status: 'filed', filedOn: '2026-12-10', reference: 'ESIC-1' }),
	ret({ kind: 'pt', stateCode: '19', due: '2026-12-21', amountPaise: 28_000 }),
	ret({ kind: 'pt', stateCode: '16', due: '2026-12-31', amountPaise: 20_800 }),
	ret({
		kind: 'pf',
		period: '2026-10',
		due: '2026-11-15',
		paidOn: '2026-11-14',
		paidPaise: 642_200,
		paymentReference: 'TRRN-9',
	}),
	ret({ kind: 'tds', period: '2026-10', periodTo: '2026-12', due: '2027-01-31', amountPaise: 7_000 }),
];

interface Options {
	returns?: StatutoryReturn[];
	locations?: unknown[];
	fails?: unknown;
	/** Payments recorded already. */
	payments?: unknown[];
	/** Posting keys that hold an entry, with the entry that turned it round when one did. */
	vouchers?: Record<string, { reversedById: string | null }>;
	/** Why an undo is held; null when nothing holds it. */
	hold?: string | null;
	/** Someone undid it at the same moment. */
	takenAlready?: boolean;
	/** The posting left no entry to turn round. */
	noReversal?: boolean;
}

function build(options: Options = {}) {
	const filings = {
		list: vi.fn(async () => []),
		insert: vi.fn(async (_filing: unknown, _context?: unknown) => {
			if (options.fails === 'filed') throw new Error('statutory_already_filed');
		}),
		payments: vi.fn(async () => options.payments ?? []),
		undoPayment: vi.fn(async (..._args: unknown[]) => !options.takenAlready),
		insertPayment: vi.fn(async (_payment: unknown, _context?: unknown) => {
			if (options.fails !== undefined && options.fails !== 'filed') throw options.fails;
		}),
	};
	const ledger = {
		chart: async () => ({
			groups: [
				{ id: 'g_bank', parentId: null, systemKey: 'bank_accounts' },
				{ id: 'g_cash', parentId: null, systemKey: 'cash_in_hand' },
				{ id: 'g_duty', parentId: null, systemKey: 'duties_and_taxes' },
			],
			ledgers: [
				{ id: 'led_hdfc', groupId: 'g_bank', name: 'HDFC', active: true },
				{ id: 'led_cash', groupId: 'g_cash', name: 'Cash', active: true },
				{ id: 'led_pf', groupId: 'g_duty', name: 'PF payable', active: true },
				{ id: 'led_pt', groupId: 'g_duty', name: 'Professional tax payable', active: true },
			],
		}),
		post: vi.fn(async (_request: unknown, _context: unknown, _by: string | null) => ({ id: 'jv_statutory' })),
		saveLedger: vi.fn(),
		addLedger: vi.fn(async () => ({ id: 'led_made' })),
		ensureRoleLedger: vi.fn(async (role: string) => `led_role_${role}`),
		voucherByKey: vi.fn(async (key: string) => options.vouchers?.[key] ?? null),
		undoHold: vi.fn(async (..._args: unknown[]) => options.hold ?? null),
		undoByKeys: vi.fn(async (..._args: unknown[]) => (options.noReversal ? null : { id: 'jv_back' })),
	};
	const runs = [
		{
			month: '2026-10',
			status: 'paid',
			rows: [
				{ pfEmployeePaise: 180_000, esiEmployeePaise: 0 },
				{ pfEmployeePaise: 100_000, esiEmployeePaise: 5_000 },
			],
		},
		{ month: '2026-11', status: 'posted', rows: [{ pfEmployeePaise: 290_000, esiEmployeePaise: 19_900 }] },
		{ month: '2026-12', status: 'draft', rows: [{ pfEmployeePaise: 999_999, esiEmployeePaise: 999 }] },
	];
	const log = { append: vi.fn(async (..._args: unknown[]) => undefined) };
	const service = new StatutoryPaymentsService(
		{ returns: vi.fn(async () => options.returns ?? RETURNS) } as never,
		filings as never,
		{ list: async () => runs } as never,
		ledger as never,
		{ withTransaction: async <T>(work: (context: unknown) => Promise<T>) => work({ session: 'tx' }) } as never,
		{
			list: async () =>
				options.locations ?? [
					{ id: 'loc_bar', active: true, warehouse: true, shipsOnline: true, createdAt: '2026-01-01' },
				],
		} as never,
		log as never,
		dateRulesOver(),
	);
	return { service, filings, ledger, log };
}

const write = (over: Record<string, unknown> = {}) =>
	({
		paidOn: '2027-01-10',
		reference: 'TRRN-1112',
		amountINR: 6_422,
		paidFromLedgerId: 'led_hdfc',
		interestINR: 0,
		damagesINR: 0,
		stateCode: null,
		...over,
	}) as never;

describe('paying a monthly return (F-19)', () => {
	it('clears the payable from the bank with interest and damages on their own ledgers, and marks it filed', async () => {
		const { service, filings, ledger, log } = build();
		const paid = await service.pay('pf', '2026-11', write({ interestINR: 82.5, damagesINR: 26.4 }), ca, NOW);
		expect(paid).toMatchObject({
			kind: 'pf',
			status: 'filed',
			filedOn: '2027-01-10',
			reference: 'TRRN-1112',
			paidOn: '2027-01-10',
			paidPaise: 642_200,
			paymentReference: 'TRRN-1112',
			paidLate: true,
		});
		expect(ledger.ensureRoleLedger.mock.calls).toEqual([
			['late_payment_interest', 'Interest on late statutory payments', 'indirect_expenses', 'adm_ca'],
			['late_payment_damages', 'Damages on late statutory payments', 'indirect_expenses', 'adm_ca'],
		]);
		expect(ledger.post).toHaveBeenCalledWith(
			{
				kind: 'payment',
				date: '2027-01-10',
				narration: 'PF for 2026-11 · TRRN-1112',
				lines: [
					{ ledger: { id: 'led_pf' }, debitPaise: 642_200, locationId: 'loc_bar' },
					{ ledger: { id: 'led_role_late_payment_interest' }, debitPaise: 8_250, locationId: 'loc_bar' },
					{ ledger: { id: 'led_role_late_payment_damages' }, debitPaise: 2_640, locationId: 'loc_bar' },
					{ ledger: { id: 'led_hdfc' }, creditPaise: 653_090, locationId: 'loc_bar' },
				],
				source: { type: 'statutoryPayment', id: 'pf:2026-11:TRRN-1112', number: 'TRRN-1112' },
				idempotencyKey: 'statutoryPayment:pf:2026-11:TRRN-1112',
				mayPostWhenClosed: false,
				// Paid on the 10th, keyed on the 20th: the edit log's line says so.
				stamp: { date: '2027-01-10', keyedLate: 10, kind: 'money' },
			},
			{ session: 'tx' },
			'adm_ca',
		);
		expect(filings.insertPayment).toHaveBeenCalledWith(
			{
				kind: 'pf',
				period: '2026-11',
				stateCode: null,
				paidOn: '2027-01-10',
				reference: 'TRRN-1112',
				amountPaise: 642_200,
				interestPaise: 8_250,
				damagesPaise: 2_640,
				paidFromLedgerId: 'led_hdfc',
				voucherId: 'jv_statutory',
				paidBy: 'adm_ca',
				paidAt: NOW.toISOString(),
			},
			{ session: 'tx' },
		);
		expect(filings.insert).toHaveBeenCalledWith(
			{
				kind: 'pf',
				period: '2026-11',
				stateCode: null,
				filedOn: '2027-01-10',
				reference: 'TRRN-1112',
				filedBy: 'adm_ca',
				filedAt: NOW.toISOString(),
			},
			{ session: 'tx' },
		);
		expect(log.append).toHaveBeenCalledWith(
			'adm_ca',
			'statutory.payment.record',
			'statutoryPayment',
			'pf:2026-11:TRRN-1112',
			[{ field: 'amount', before: null, after: 6_530.9 }],
			{ voucherId: 'jv_statutory' },
			{ session: 'tx' },
		);
	});

	it('pays a return already marked filed without filing it again, on time, with no interest ledgers', async () => {
		const { service, filings, ledger } = build();
		const paid = await service.pay(
			'esi',
			'2026-11',
			write({ paidOn: '2026-12-12', amountINR: 765 }),
			undefined,
			// Paid today, 12 December: an older day is an accountant's to enter.
			new Date('2026-12-12T06:00:00.000Z'),
		);
		expect(paid).toMatchObject({ filedOn: '2026-12-10', reference: 'ESIC-1', paidLate: false });
		expect(filings.insert).not.toHaveBeenCalled();
		expect(ledger.ensureRoleLedger).not.toHaveBeenCalled();
		expect(ledger.post.mock.calls[0]?.[2]).toBeNull();
		expect((ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toHaveLength(2);
	});

	it('pays professional tax to the State named, the only State of the month when none is, and asks when there are two', async () => {
		const { service, ledger } = build();
		await service.pay('pt', '2026-11', write({ stateCode: '19', amountINR: 280 }), ca, NOW);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			narration: 'Professional tax for 2026-11 (State 19) · TRRN-1112',
			source: { id: 'pt:2026-11:19:TRRN-1112' },
		});
		const tripura = await build().service.pay('pt', '2026-11', write({ stateCode: '16', amountINR: 208 }), ca, NOW);
		expect(tripura.stateCode).toBe('16');
		// Agartala (Tripura) and West Bengal both owe for November: which one is paid must be said.
		expect(
			await build()
				.service.pay('pt', '2026-11', write(), ca, NOW)
				.catch((e: unknown) => code(e)),
		).toBe('statutory_state_needed');
		expect(
			await build()
				.service.pay('pt', '2026-11', write({ stateCode: '27' }), ca, NOW)
				.catch((e: unknown) => code(e)),
		).toBe('statutory_return_not_found');
		const onlyTripura = build({ returns: [ret({ kind: 'pt', stateCode: '16', amountPaise: 20_800 })] });
		expect((await onlyTripura.service.pay('pt', '2026-11', write({ amountINR: 208 }), ca, NOW)).stateCode).toBe(
			'16',
		);
		// PF takes no State, whatever is sent.
		expect((await build().service.pay('pf', '2026-11', write({ stateCode: '19' }), ca, NOW)).stateCode).toBeNull();
		// The welfare fund's payable is made the first time, as the run makes it.
		const lwf = build({ returns: [ret({ kind: 'lwf', stateCode: '19', amountPaise: 2_100 })] });
		await lwf.service.pay('lwf', '2026-11', write({ amountINR: 21 }), ca, NOW);
		expect(lwf.ledger.addLedger).toHaveBeenCalledWith(
			{ name: 'Labour welfare fund payable', groupId: 'g_duty', active: true, expectedUpdatedAt: null },
			'adm_ca',
			[],
			'led_payroll_lwfPayable',
		);
	});

	it('refuses salary TDS, a return not there or paid already, a day ahead or before the month, cash, and no location', async () => {
		const refused = async (promise: Promise<unknown>) => promise.catch((error: unknown) => error);
		const tds = await refused(build().service.pay('tds', '2026-10', write(), ca, NOW));
		expect([tds instanceof BadRequestException, code(tds)]).toEqual([true, 'statutory_tds_paid_by_challan']);
		const missing = await refused(build().service.pay('pf', '2026-05', write(), ca, NOW));
		expect([missing instanceof NotFoundException, code(missing)]).toEqual([true, 'statutory_return_not_found']);
		// October is paid in full: a challan for more of it is more than is still payable.
		const over = await refused(build().service.pay('pf', '2026-10', write({ amountINR: 1 }), ca, NOW));
		expect([over instanceof BadRequestException, code(over)]).toEqual([true, 'statutory_payment_over_due']);
		expect(code(await refused(build().service.pay('pf', '2026-11', write({ amountINR: 6_422.01 }), ca, NOW)))).toBe(
			'statutory_payment_over_due',
		);
		// It is 20 January 2027: November's PF was paid on a day from 1 November to today.
		for (const [paidOn, why] of [
			['2027-01-21', 'paid_in_future'],
			['2026-10-31', 'statutory_paid_before_period'],
		] as const) {
			const { service, filings, ledger } = build();
			expect(await refusedDay(service.pay('pf', '2026-11', write({ paidOn }), ca, NOW))).toEqual({
				code: why,
				path: 'paidOn',
				field: 'payroll.statutoryPaidOn',
				sent: paidOn,
				first: '2026-11-01',
				last: '2027-01-20',
			});
			expect([ledger.post, filings.insertPayment].map((step) => step.mock.calls.length)).toEqual([0, 0]);
		}
		expect(
			code(await refused(build().service.pay('pf', '2026-11', write({ paidFromLedgerId: 'led_cash' }), ca, NOW))),
		).toBe('cash_move_needs_bank');
		expect(code(await refused(build({ locations: [] }).service.pay('pf', '2026-11', write(), ca, NOW)))).toBe(
			'books_need_a_location',
		);
	});

	it('takes several challans for one return: part now, the rest later, and interest alone after it is paid', async () => {
		const part = await build().service.pay('pf', '2026-11', write({ amountINR: 4_000 }), ca, NOW);
		// Part paid: no day it was paid yet, filed with this challan.
		expect(part).toMatchObject({ paidPaise: 400_000, paidOn: null, paidLate: false, status: 'filed' });
		const partly = ret({ paidPaise: 400_000, status: 'filed', filedOn: '2027-01-05', reference: 'TRRN-1' });
		const rest = build({ returns: [partly] });
		const done = await rest.service.pay('pf', '2026-11', write({ amountINR: 2_422, reference: 'TRRN-2' }), ca, NOW);
		expect(done).toMatchObject({ paidPaise: 642_200, paidOn: '2027-01-10', paidLate: true, filedOn: '2027-01-05' });
		expect(rest.filings.insert).not.toHaveBeenCalled();
		// Interest paid on its own after the return is paid in full: no payable line, the bank pays the interest.
		const paidUp = ret({ paidPaise: 642_200, paidOn: '2027-01-10', status: 'filed', filedOn: '2027-01-10' });
		const later = build({ returns: [paidUp] });
		const interest = await later.service.pay(
			'pf',
			'2026-11',
			write({ amountINR: 0, interestINR: 82.5, reference: 'TRRN-3' }),
			ca,
			NOW,
		);
		expect(interest).toMatchObject({ paidOn: '2027-01-10', paidPaise: 642_200, paymentReference: 'TRRN-3' });
		expect((later.ledger.post.mock.calls[0]?.[0] as { lines: unknown[] }).lines).toEqual([
			{ ledger: { id: 'led_role_late_payment_interest' }, debitPaise: 8_250, locationId: 'loc_bar' },
			{ ledger: { id: 'led_hdfc' }, creditPaise: 8_250, locationId: 'loc_bar' },
		]);
	});

	it('says paid already when someone else just paid or filed it, and passes on any other failure', async () => {
		// The same challan pressed twice, or someone filing at the same moment: refused, never paid twice.
		for (const fails of [new Error('statutory_already_paid'), 'filed']) {
			const raced = await build({ fails })
				.service.pay('pf', '2026-11', write(), ca, NOW)
				.catch((error: unknown) => error);
			expect([raced instanceof ConflictException, code(raced)]).toEqual([true, 'statutory_already_paid']);
		}
		const full = new Error('disk full');
		await expect(build({ fails: full }).service.pay('pf', '2026-11', write(), ca, NOW)).rejects.toBe(full);
		const odd = { code: 'not an error' };
		await expect(build({ fails: odd }).service.pay('pf', '2026-11', write(), ca, NOW)).rejects.toBe(odd);
	});
});

describe('a challan recorded again after an undo (NB-01)', () => {
	it('posts under a key of its own, past every undone entry of the same challan', async () => {
		const base = 'statutoryPayment:pf:2026-11:TRRN-1112';
		const once = build({ vouchers: { [base]: { reversedById: 'jv_back' } } });
		await once.service.pay('pf', '2026-11', write(), owner, NOW);
		expect(once.ledger.post.mock.calls[0]?.[0]).toMatchObject({
			idempotencyKey: `${base}:1`,
			mayPostWhenClosed: true,
		});
		const twice = build({
			vouchers: { [base]: { reversedById: 'jv_back' }, [`${base}:1`]: { reversedById: 'jv_back2' } },
		});
		await twice.service.pay('pf', '2026-11', write(), ca, NOW);
		expect(twice.ledger.post.mock.calls[0]?.[0]).toMatchObject({ idempotencyKey: `${base}:2` });
		// The same press sent twice, its entry standing: the same key, so nothing is posted a second time.
		const again = build({ vouchers: { [base]: { reversedById: null } } });
		await again.service.pay('pf', '2026-11', write(), ca, NOW);
		expect(again.ledger.post.mock.calls[0]?.[0]).toMatchObject({ idempotencyKey: base });
	});
});

describe('undoing a payment recorded wrongly (NB-01)', () => {
	const recorded = (over: Record<string, unknown> = {}) => ({
		kind: 'pt',
		period: '2026-11',
		stateCode: '19',
		paidOn: '2027-01-10',
		reference: 'PT-77',
		amountPaise: 28_000,
		interestPaise: 0,
		damagesPaise: 0,
		paidFromLedgerId: 'led_hdfc',
		voucherId: 'jv_pt',
		paidBy: 'adm_ca',
		paidAt: NOW.toISOString(),
		...over,
	});
	const undo = (over: Record<string, unknown> = {}) =>
		({ reason: 'Wrong bank', on: null, reference: 'PT-77', stateCode: null, ...over }) as never;
	const west = recorded();
	const tripura = recorded({ stateCode: '16', amountPaise: 20_800, voucherId: 'jv_pt16' });

	it('turns its entry round and takes it off the payments that count, in one transaction, and logs why', async () => {
		const { service, filings, ledger, log } = build({ payments: [recorded({ kind: 'esi' }), west, tripura] });
		expect(await service.undoPayment('pt', '2026-11', undo(), ca, NOW)).toEqual({ undone: true });
		const key = 'statutoryPayment:pt:2026-11:19:PT-77';
		// With no day named it is undone today.
		expect(ledger.undoHold).toHaveBeenCalledWith([key], '2027-01-20', '2027-01-20');
		expect(ledger.undoByKeys).toHaveBeenCalledWith(
			[key],
			{ on: '2027-01-20', reason: 'Professional tax payment PT-77 undone: Wrong bank' },
			{ session: 'tx' },
			'adm_ca',
			false,
		);
		expect(filings.undoPayment).toHaveBeenCalledWith(
			west,
			{ on: '2027-01-20', reason: 'Wrong bank', at: NOW.toISOString(), by: 'adm_ca', voucherId: 'jv_back' },
			{ session: 'tx' },
		);
		expect(log.append).toHaveBeenCalledWith(
			'adm_ca',
			'statutory.payment.undo',
			'statutoryPayment',
			key,
			[],
			{ reason: 'Wrong bank', on: '2027-01-20', amountPaise: 28_000, voucherId: 'jv_pt' },
			{ session: 'tx' },
		);
	});

	it('undoes the State’s payment named, on the day named, past an earlier undo of the same challan', async () => {
		const key = 'statutoryPayment:pt:2026-11:16:PT-77';
		const { service, filings, ledger } = build({
			payments: [west, tripura],
			vouchers: { [key]: { reversedById: 'jv_before' } },
			noReversal: true,
		});
		await service.undoPayment('pt', '2026-11', undo({ stateCode: '16', on: '2027-01-15' }), owner, NOW);
		expect(ledger.undoHold).toHaveBeenCalledWith([`${key}:1`], '2027-01-15', '2027-01-20');
		// The owner may undo it in a month whose books are closed; nobody signed in may not.
		expect(ledger.undoByKeys.mock.calls[0]?.slice(3)).toEqual(['adm_owner', true]);
		expect(filings.undoPayment.mock.calls[0]).toEqual([
			tripura,
			expect.objectContaining({ on: '2027-01-15', voucherId: null }),
			{ session: 'tx' },
		]);
		const nobody = build({ payments: [recorded({ kind: 'pf', stateCode: null })] });
		await nobody.service.undoPayment('pf', '2026-11', undo(), undefined);
		expect(nobody.ledger.undoByKeys.mock.calls[0]?.slice(3)).toEqual([null, false]);
		expect(nobody.log.append.mock.calls[0]?.slice(0, 4)).toEqual([
			null,
			'statutory.payment.undo',
			'statutoryPayment',
			'statutoryPayment:pf:2026-11:PT-77',
		]);
	});

	it('refuses a payment not there, one a bank line is matched to, and one undone at the same moment', async () => {
		const attempt = (options: Options, over: Record<string, unknown> = {}, period = '2026-11') =>
			build({ payments: [west], ...options })
				.service.undoPayment('pt', period, undo(over), ca, NOW)
				.catch((error: unknown) => error);
		for (const missing of [
			await attempt({}, { reference: 'PT-78' }),
			await attempt({}, { stateCode: '16' }),
			await attempt({}, {}, '2026-10'),
		])
			expect([missing instanceof NotFoundException, code(missing)]).toEqual([
				true,
				'statutory_payment_not_found',
			]);
		const matched = await attempt({ hold: 'undo_bank_matched' });
		expect([matched instanceof BadRequestException, code(matched)]).toEqual([true, 'undo_bank_matched']);
		const raced = build({ payments: [west], takenAlready: true });
		const lost = await raced.service.undoPayment('pt', '2026-11', undo(), ca, NOW).catch((error: unknown) => error);
		expect([lost instanceof ConflictException, code(lost)]).toEqual([true, 'statutory_payment_not_found']);
		expect(raced.log.append).not.toHaveBeenCalled();
	});
});

describe('the employees’ contributions paid late (F-19, s.36(1)(va))', () => {
	it('lists the year’s PF and ESI with the employees’ share and the day paid, the filing day before payments', async () => {
		const returns = [
			ret({ kind: 'pf', period: '2026-10', due: '2026-11-15', paidOn: '2026-11-20' }),
			ret({ kind: 'esi', period: '2026-10', due: '2026-11-15', paidOn: undefined, filedOn: '2026-11-15' }),
			ret({ kind: 'pf', period: '2026-11', due: '2026-12-15' }),
			ret({ kind: 'pt', period: '2026-11' }),
			ret({ kind: 'pf', period: '2025-11', due: '2025-12-15', paidOn: '2025-12-01' }),
			ret({ kind: 'esi', period: '2026-12', due: '2027-01-15' }),
		];
		const rows = await build({ returns }).service.late('2026-27', NOW);
		expect(rows).toEqual([
			{
				kind: 'esi',
				period: '2026-10',
				due: '2026-11-15',
				employeesSharePaise: 5_000,
				paidOn: '2026-11-15',
				daysLate: 0,
			},
			{
				kind: 'pf',
				period: '2026-10',
				due: '2026-11-15',
				employeesSharePaise: 280_000,
				paidOn: '2026-11-20',
				daysLate: 5,
			},
			{
				kind: 'pf',
				period: '2026-11',
				due: '2026-12-15',
				employeesSharePaise: 290_000,
				paidOn: null,
				daysLate: 36,
			},
		]);
		expect((await build().service.late('2026-27')).length).toBeGreaterThan(0);
	});
});

describe('the statutory dues (V-20, V-06)', () => {
	const registrations = [
		{ id: 'gst_wb', gstin: '19DBYPS6736R1ZZ', active: true },
		{ id: 'gst_tr', gstin: '16DBYPS6736R1ZX', active: true },
		{ id: 'gst_old', gstin: '19DBYPS6736R2ZY', active: false },
	];
	function dues(
		options: {
			profile?: unknown;
			calendarFails?: unknown;
			since?: string | null;
			returns?: StatutoryReturn[];
		} = {},
	) {
		const gst = {
			calendar: vi.fn(async (query: { gstRegistrationId: string }) => {
				if (query.gstRegistrationId === 'gst_tr') {
					if (options.calendarFails !== undefined) throw options.calendarFails;
					throw new BadRequestException({ message: 'gst_due_dates_not_installed' });
				}
				return {
					gstin: '19DBYPS6736R1ZZ',
					rows: [{ returnType: 'GSTR-3B', period: '2026-12', dueOn: '2027-01-20', status: 'prepared' }],
				};
			}),
		};
		const templates = { ruleSetEntries: vi.fn(async (_code: string) => TDS_DUE_DATES.entries) };
		const service = new StatutoryDuesService(
			gst as never,
			{
				payable: async () => [
					{
						month: '2026-12',
						code: '194-I',
						deductedINR: 2_000,
						dueOn: '2027-01-07',
						paidINR: 0,
						challans: [],
					},
				],
				tanDutySince: async () => (options.since === undefined ? '2026-12' : options.since),
			} as never,
			{ returns: async () => options.returns ?? [ret({})] } as never,
			{
				getProfile: async () => (options.profile === undefined ? { tan: null } : options.profile),
				listRegistrations: async () => registrations,
			} as never,
			templates as never,
		);
		return { service, gst, templates };
	}

	it('brings GST returns, TDS payable and payroll returns into one list by due day, names a GSTIN without due days and a missing TAN', async () => {
		const { service, gst } = dues();
		const found = await service.dues(7, NOW);
		expect(found).toEqual({
			rows: [
				{
					area: 'payroll',
					kind: 'pf',
					period: '2026-11',
					of: null,
					due: '2026-12-15',
					owedPaise: 642_200,
					status: 'overdue',
				},
				{
					area: 'tds',
					kind: 'tds_payment',
					period: '2026-12',
					of: '194-I',
					due: '2027-01-07',
					owedPaise: 200_000,
					status: 'overdue',
				},
				{
					area: 'gst',
					kind: 'GSTR-3B',
					period: '2026-12',
					of: '19DBYPS6736R1ZZ',
					due: '2027-01-20',
					owedPaise: null,
					status: 'soon',
				},
			],
			tanMissing: { since: '2026-12', applyBy: '2027-01-31' },
			gstSkipped: ['16DBYPS6736R1ZX'],
		});
		expect(gst.calendar).toHaveBeenCalledWith({ gstRegistrationId: 'gst_wb', chip: 'due' }, NOW);
		expect(gst.calendar).toHaveBeenCalledTimes(2);
		expect((await dues({ profile: { tan: 'CALK12345E' } }).service.dues(7)).tanMissing).toBeNull();
		expect((await dues({ profile: null }).service.dues(7, NOW)).tanMissing).not.toBeNull();
	});

	it('reads the TAN’s last day by the month of the first TDS under a TAN, and asks for none when only PAN-paid TDS was deducted', async () => {
		const { service, templates } = dues();
		await service.dues(7, NOW);
		expect(templates.ruleSetEntries).toHaveBeenCalledWith('RS-TDS-DUE');
		// 194-IB or 194M alone (paid by PAN): no TAN duty, no rule read.
		const panOnly = dues({ since: null });
		expect((await panOnly.service.dues(7, NOW)).tanMissing).toBeNull();
		expect(panOnly.templates.ruleSetEntries).not.toHaveBeenCalled();
	});

	it('lists what is still owed on a return part paid, and leaves out one paid in full', async () => {
		const returns = [
			ret({ paidPaise: 400_000, status: 'filed', filedOn: '2027-01-05' }),
			ret({ kind: 'esi', paidPaise: 76_500, amountPaise: 76_500, paidOn: '2026-12-10', status: 'filed' }),
		];
		const rows = (await dues({ returns }).service.dues(7, NOW)).rows.filter((r) => r.area === 'payroll');
		expect(rows).toEqual([expect.objectContaining({ kind: 'pf', owedPaise: 242_200 })]);
	});

	it('passes on any other failure of the GST calendar', async () => {
		const other = new BadRequestException({ message: 'gst_registration_unknown' });
		await expect(dues({ calendarFails: other }).service.dues(7, NOW)).rejects.toBe(other);
		const plain = new Error('down');
		await expect(dues({ calendarFails: plain }).service.dues(7, NOW)).rejects.toBe(plain);
	});
});

describe('the routes', () => {
	it('hand each call on, behind Post payroll to pay or undo, See payroll and See the books to read', () => {
		const payments = { pay: vi.fn(() => 'paid'), late: vi.fn(() => 'late'), undoPayment: vi.fn(() => 'undone') };
		const c = new StatutoryPaymentsController(payments as never);
		expect(c.pay('pf', '2026-11', write(), ca)).toBe('paid');
		expect(payments.pay).toHaveBeenCalledWith('pf', '2026-11', write(), ca);
		const body = { reason: 'Wrong bank', on: null, reference: 'TRRN-1112', stateCode: null } as never;
		expect(c.undoPayment('pf', '2026-11', body, ca)).toBe('undone');
		expect(payments.undoPayment).toHaveBeenCalledWith('pf', '2026-11', body, ca);
		expect(c.late({ year: '2026-27' })).toBe('late');
		expect(payments.late).toHaveBeenCalledWith('2026-27');
		const service = { dues: vi.fn(() => 'dues') };
		expect(new StatutoryDuesController(service as never).dues({ within: 10 })).toBe('dues');
		expect(service.dues).toHaveBeenCalledWith(10);
		const reflector = new Reflector();
		expect([
			reflector.get(PERMISSIONS_KEY, StatutoryPaymentsController.prototype.pay),
			reflector.get(PERMISSIONS_KEY, StatutoryPaymentsController.prototype.undoPayment),
			reflector.get(PERMISSIONS_KEY, StatutoryPaymentsController.prototype.late),
			reflector.get(PERMISSIONS_KEY, StatutoryDuesController.prototype.dues),
		]).toEqual([['payroll.post'], ['payroll.post'], ['payroll.index'], ['accounts.index']]);
	});
});

describe('a payable renamed on Accounts › Ledgers', () => {
	const books = (over: object) => ({
		chart: async () => ({
			groups: [{ id: 'g_duty', systemKey: 'duties_and_taxes' }],
			ledgers: [
				{ id: 'led_payroll_pfPayable', groupId: 'g_duty', name: 'Provident fund', active: true, ...over },
			],
		}),
		saveLedger: vi.fn(),
		addLedger: vi.fn(async () => ({ id: 'led_made' })),
	});

	it('is still the one payroll owes on and a payment clears; one switched off is not', async () => {
		const [renamed, off] = [books({}), books({ active: false })];
		expect(await payrollLedger(renamed as never, 'pfPayable', 'adm_ca')).toBe('led_payroll_pfPayable');
		expect(renamed.addLedger).not.toHaveBeenCalled();
		expect(await payrollLedger(off as never, 'pfPayable', 'adm_ca')).toBe('led_made');
	});
});
