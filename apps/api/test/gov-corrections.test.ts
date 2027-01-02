import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { GovCorrection, GovCorrectionListFilter } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { PERMISSIONS_KEY } from '../src/auth/session.guard';
import { GovCorrectionsController } from '../src/gov-corrections/gov-corrections.controller';
import { GovCorrectionsModule } from '../src/gov-corrections/gov-corrections.module';
import { GovCorrectionsService } from '../src/gov-corrections/gov-corrections.service';

import { dayChecks, dayRefusal } from './day-checks';

/**
 * Accounts › Government corrections (brief "Refunds, fees and draft entries" round 3, E7/E9/E10, approved 19 Dec 2026):
 * recording, changing, paying (demand, protest, what the decision left, a refund) and deciding, each posting saved
 * with its record and its audit row in one transaction.
 */

const NOW = new Date('2026-12-19T06:30:00.000Z');
const owner = { userId: 'adm_owner', permissions: ['accounts.post'] } as never;
const limited = { userId: 'adm_limited', permissions: ['accounts.post'] } as never;
const write = (over: Record<string, unknown> = {}) => ({
	tax: 'income_tax',
	form: 'assessment_order',
	period: { kind: 'year', year: '2023-24' },
	foundBy: 'department',
	order: { date: '2026-11-12', reference: 'DIN on file' },
	whatWasWrong: 'Cash deposits of ₹4,00,000 not explained',
	demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, penaltyPaise: 6_000_000 },
	status: 'under_appeal',
	appeal: { filedOn: '2026-12-05', note: 'the share the law asks paid under protest' },
	locationId: 'loc_kol',
	...over,
});
const group = (systemKey: string) => ({
	id: `grp_${systemKey}`,
	systemKey,
	roles: [],
	parentId: null,
	nature: 'asset',
});

function setup(
	options: { kind?: string; banks?: number; priorGroup?: boolean; groups?: string[]; profile?: unknown } = {},
) {
	const store = new Map<string, GovCorrection>();
	const chart = {
		groups: [
			...(
				options.groups ?? [
					'bank_accounts',
					'indirect_expenses',
					'loans_and_advances',
					'duties_and_taxes',
					'indirect_incomes',
				]
			).map(group),
			...(options.priorGroup ? [group('prior_period_items')] : []),
		],
		ledgers: [
			...Array.from({ length: options.banks ?? 1 }, (_, i) => ({
				id: `led_bank${i}`,
				name: i ? 'SBI current' : 'HDFC current',
				groupId: 'grp_bank_accounts',
				active: true,
				systemKey: null,
				roles: [],
			})),
			{
				id: 'led_int',
				name: 'Interest on taxes',
				groupId: 'grp_indirect_expenses',
				active: true,
				systemKey: null,
				roles: ['interest_on_taxes'],
			},
		],
	};
	let journals = 0;
	let numbers = 0;
	const register = {
		get: vi.fn(async (id: string) => store.get(id) ?? null),
		insert: vi.fn(async (c: GovCorrection) => void store.set(c.id, c)),
		save: vi.fn(async (c: GovCorrection, expected: number) => {
			if (store.get(c.id)?.version !== expected) throw new Error('gov_correction_changed');
			const next = { ...c, version: expected + 1 };
			store.set(c.id, next);
			return next;
		}),
		list: vi.fn(async (q: { filter: GovCorrectionListFilter }) => ({
			items: [...store.values()],
			total: store.size,
			counts: { all: store.size, open: 0, under_appeal: 0, closed: 0, [q.filter]: store.size },
		})),
		forStatements: vi.fn(async () => [...store.values()]),
	};
	const audit = {
		append: vi.fn(async (row: unknown, context?: unknown) => {
			void context;
			return row;
		}),
	};
	const ledger = {
		post: vi.fn(
			async (
				request: {
					lines: {
						ledger: { role: string } | { id: string };
						locationId: string;
						debitPaise?: number;
						creditPaise?: number;
					}[];
				},
				context?: unknown,
			) => {
				void context;
				journals += 1;
				return {
					id: `jv_${journals}`,
					number: `JV/26-27/00041${journals}`,
					lines: request.lines.map((l) => ({
						ledgerId: 'role' in l.ledger ? `led_${l.ledger.role}` : l.ledger.id,
						locationId: l.locationId,
						debitPaise: l.debitPaise ?? 0,
						creditPaise: l.creditPaise ?? 0,
					})),
				};
			},
		),
		chart: vi.fn(async () => chart),
		ensureRoleLedger: vi.fn(async (role: string, name: string) => {
			chart.ledgers.push({
				id: `led_${role}`,
				name,
				groupId: 'grp_x',
				active: true,
				systemKey: null,
				roles: [role],
			});
			return `led_${role}`;
		}),
	};
	const years = {
		get: vi.fn(async (year: string) => (year === '2025-26' ? { closingVoucherId: 'jv_close' } : null)),
	};
	const editLog = {
		entries: vi.fn(async () => [
			{
				at: NOW.toISOString(),
				who: 'Owner',
				role: null,
				action: 'govCorrection.record',
				diffs: [],
				metadata: {},
			},
		]),
	};
	const service = new GovCorrectionsService(
		register as never,
		{ withTransaction: async (work: (context: unknown) => Promise<unknown>) => work({ session: 'tx' }) } as never,
		audit as never,
		{
			getProfile: async () =>
				'profile' in options ? options.profile : { booksStartOn: '2025-04-01', financialYearStartMonth: 4 },
		} as never,
		years as never,
		{
			list: async () => [
				{ id: 'loc_kol', name: 'Kolkata warehouse', active: true },
				{ id: 'loc_far', name: 'Siliguri store', active: true },
				{ id: 'loc_old', name: 'Old shop', active: false },
			],
		} as never,
		ledger as never,
		{ issue: vi.fn(async () => `GC/26-27/000${++numbers}`) } as never,
		{ kind: async () => options.kind ?? 'partnership' } as never,
		{
			scope: async (p?: { userId: string }) =>
				p?.userId === 'adm_limited' ? { all: false, ids: ['loc_far'] } : { all: true, ids: [] },
		} as never,
		editLog as never,
		dayChecks(),
	);
	const actions = () => audit.append.mock.calls.map(([row]) => (row as { action: string }).action);
	return { service, store, register, audit, ledger, chart, years, actions };
}

const refusal = (code: string) => expect.objectContaining({ message: code });

describe('recording a correction', () => {
	it('numbers it, keeps the appeal, and writes Recorded and Appeal filed in the same transaction', async () => {
		const { service, actions, audit } = setup();
		const row = await service.record(write() as never, owner, NOW);
		expect(row).toMatchObject({
			number: 'GC/26-27/0001',
			belongsTo: 'FY 2023-24',
			status: 'under_appeal',
			figures: { disputed: { taxPaise: 12_000_000 } },
		});
		expect(actions()).toEqual(['govCorrection.record', 'govCorrection.appeal']);
		expect(audit.append.mock.calls[0]?.[1]).toEqual({ session: 'tx' });
		expect(audit.append.mock.calls[1]?.[0]).toMatchObject({
			entityType: 'govCorrection',
			retentionTier: 'books',
			metadata: { on: '2026-12-05', disputedPaise: 22_320_000 },
		});
	});

	it('keeps an order only on an order’s form and an appeal only under appeal; a filed or closed status has its row', async () => {
		const { service, actions } = setup();
		const filed = await service.record(
			write({
				tax: 'gst',
				form: 'drc03',
				status: 'correction_filed',
				period: { kind: 'month', month: '2025-10' },
				returnType: 'GSTR-1',
			}) as never,
			owner,
			NOW,
		);
		expect(filed).toMatchObject({ order: null, appeal: null, belongsTo: 'Oct 2025 · GSTR-1' });
		await service.record(write({ status: 'closed' }) as never, owner, NOW);
		expect(actions()).toEqual([
			'govCorrection.record',
			'govCorrection.correction_filed',
			'govCorrection.record',
			'govCorrection.closed',
		]);
		await service.record(write({ status: 'open' }) as never, owner, NOW);
		expect(actions().at(-1)).toBe('govCorrection.record');
	});

	it('refuses what the rules refuse, a location switched off, and one the person may not see', async () => {
		const { service, register } = setup();
		await expect(service.record(write({ demand: {} }) as never, owner, NOW)).rejects.toMatchObject({
			response: refusal('gc_demand_empty'),
		});
		await expect(service.record(write({ locationId: 'loc_old' }) as never, owner, NOW)).rejects.toBeInstanceOf(
			BadRequestException,
		);
		await expect(service.record(write() as never, limited, NOW)).rejects.toBeInstanceOf(ForbiddenException);
		expect(register.insert).not.toHaveBeenCalled();
	});
});

describe('the register and one correction', () => {
	it('lists rows with their periods and figures', async () => {
		const { service } = setup();
		const row = await service.record(write() as never, owner, NOW);
		// The second answer to one that was added.
		expect(await service.row(row.id)).toEqual(row);
		await expect(service.row('gc_gone')).rejects.toMatchObject({ status: 404 });
		const list = await service.list({ filter: 'under_appeal' });
		expect(list).toMatchObject({ total: 1, counts: { under_appeal: 1 }, items: [{ belongsTo: 'FY 2023-24' }] });
	});

	it('says a year before these books is finalised, a closed year closed, and shows its entries with names', async () => {
		const { service, store } = setup();
		const row = await service.record(write() as never, owner, NOW);
		const gone = await service.get('gc_none').catch((error: unknown) => error);
		expect(gone).toBeInstanceOf(NotFoundException);
		expect(gone).toMatchObject({ response: { issues: [{ code: 'gov_correction_not_found' }] } });
		const view = await service.get(row.id);
		expect(view).toMatchObject({
			yearState: 'finalised',
			locationName: 'Kolkata warehouse',
			entries: [],
			history: [{ who: 'Owner' }],
		});
		const c = store.get(row.id) as GovCorrection;
		store.set(row.id, {
			...c,
			period: { kind: 'quarter', year: '2025-26', quarter: 4 },
			locationId: 'loc_gone',
			payments: [
				{
					id: 'gcp_1',
					kind: 'protest',
					against: 'demand',
					split: { taxPaise: 100, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 },
					refundInterestPaise: 0,
					challan: 'C1',
					paidOn: '2027-01-06',
					bankLedgerId: 'led_bank0',
					journalVoucherId: 'jv_9',
					journalNumber: 'JV/26-27/000009',
					narration: 'Paid under protest',
					lines: [
						{ ledgerId: 'led_bank0', role: 'bank', locationId: 'loc_kol', debitPaise: 0, creditPaise: 100 },
						{
							ledgerId: 'led_gone',
							role: 'tax_paid_under_protest',
							locationId: 'loc_gone',
							debitPaise: 100,
							creditPaise: 0,
						},
					],
					at: NOW.toISOString(),
					by: null,
				},
			],
			decision: {
				outcome: 'won',
				decidedOn: '2026-12-10',
				reference: '',
				upheld: { taxPaise: 0, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 },
				journalVoucherId: 'jv_10',
				journalNumber: 'JV/26-27/000010',
				narration: 'Appeal decided',
				lines: [],
				at: NOW.toISOString(),
				by: null,
			},
		});
		const closed = await service.get(row.id);
		expect(closed.yearState).toBe('closed');
		expect(closed.locationName).toBe('loc_gone');
		expect(closed.entries.map((e) => [e.number, e.year])).toEqual([
			['JV/26-27/000010', '2026-27'],
			['JV/26-27/000009', '2026-27'],
		]);
		expect(closed.entries[1]?.lines).toEqual([
			{ ledgerName: 'HDFC current', locationName: 'Kolkata warehouse', debitPaise: 0, creditPaise: 100 },
			{ ledgerName: 'led_gone', locationName: 'loc_gone', debitPaise: 100, creditPaise: 0 },
		]);
		const current = store.get(row.id) as GovCorrection;
		store.set(row.id, {
			...current,
			period: { kind: 'month', month: '2026-11' },
			decision: { ...(current.decision as NonNullable<GovCorrection['decision']>), journalVoucherId: null },
		});
		const open = await service.get(row.id);
		expect(open.yearState).toBeNull();
		expect(open.entries).toHaveLength(1);
	});

	it('reads the books start and year start from defaults when the company profile is not saved', async () => {
		const { service } = setup({ profile: null });
		const row = await service.record(write() as never, owner, NOW);
		expect((await service.get(row.id)).yearState).toBeNull();
	});
});

describe('changing a correction', () => {
	it('names each field changed, saves by version, and writes a status row only when the status moves', async () => {
		const { service, audit, actions } = setup();
		const row = await service.record(write({ status: 'open', appeal: null }) as never, owner, NOW);
		await expect(service.edit(row.id, write({ version: 3 }) as never, owner, NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		await expect(
			service.edit(row.id, write({ version: 0, demand: {} }) as never, owner, NOW),
		).rejects.toMatchObject({
			response: refusal('gc_demand_empty'),
		});
		const same = await service.edit(
			row.id,
			write({ version: 0, status: 'open', appeal: null, whatWasWrong: 'Cash deposits not explained' }) as never,
			owner,
			NOW,
		);
		expect(same.version).toBe(1);
		expect(audit.append.mock.calls.at(-1)?.[0]).toMatchObject({
			action: 'govCorrection.edit',
			diffs: [
				{
					field: 'whatWasWrong',
					before: 'Cash deposits of ₹4,00,000 not explained',
					after: 'Cash deposits not explained',
				},
			],
		});
		const appealed = await service.edit(row.id, write({ version: 1, locationId: 'loc_far' }) as never, owner, NOW);
		expect(appealed).toMatchObject({ status: 'under_appeal', locationId: 'loc_far' });
		expect(actions().slice(-2)).toEqual(['govCorrection.edit', 'govCorrection.appeal']);
		await expect(
			service.edit(row.id, write({ version: 2, locationId: 'loc_kol' }) as never, limited, NOW),
		).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('records who did it as nobody when no one is signed in, and reads a missing order as none', async () => {
		const { service, audit } = setup();
		const row = await service.record(write({ tax: 'gst', form: 'drc03', status: 'open' }) as never, undefined, NOW);
		expect(row.createdBy).toBeNull();
		await service.edit(
			row.id,
			write({ tax: 'gst', form: 'drc03', status: 'open', whatWasWrong: 'Late', version: 0 }) as never,
			undefined,
			NOW,
		);
		expect(audit.append.mock.calls.at(-1)?.[0]).toMatchObject({
			actorUserId: null,
			diffs: [{ field: 'whatWasWrong' }],
		});
	});

	it('is about a year or a quarter that is over, and keeps the one it has', async () => {
		const { service } = setup();
		const about = (period: Record<string, unknown>, over: Record<string, unknown> = {}) =>
			write({ tax: 'gst', form: 'drc03', status: 'open', order: null, appeal: null, period, ...over }) as never;
		const quarter = (number: number, year = '2026-27') => about({ kind: 'quarter', year, quarter: number });
		// NOW is 19 December 2026: that financial year runs, and so does its third quarter.
		const running = [about({ kind: 'year', year: '2026-27' }), quarter(3), quarter(4)];
		for (const wrong of running)
			await expect(service.record(wrong, owner, NOW)).rejects.toMatchObject(dayRefusal('gc_period_running'));
		await expect(service.record(quarter(1, '2027-28'), owner, NOW)).rejects.toMatchObject(
			dayRefusal('date_after_today'),
		);
		const row = await service.record(quarter(2), owner, NOW);
		expect(row.period).toEqual({ kind: 'quarter', year: '2026-27', quarter: 2 });

		// Saved while its quarter ran: it can still be corrected, but it takes no other period that runs.
		const inMay = new Date('2026-05-08T06:30:00.000Z');
		const kept = { kind: 'quarter', year: '2026-27', quarter: 2 };
		const changed = await service.edit(
			row.id,
			about(kept, { version: 0, whatWasWrong: 'Tax missed' }),
			owner,
			inMay,
		);
		expect(changed).toMatchObject({ whatWasWrong: 'Tax missed', version: 1 });
		for (const period of [
			{ ...kept, quarter: 1 },
			{ kind: 'year', year: '2026-27' },
		])
			await expect(service.edit(row.id, about(period, { version: 1 }), owner, inMay)).rejects.toMatchObject(
				dayRefusal('gc_period_running'),
			);
	});

	it('is about a month that is over, and keeps the one it has; its order and its appeal follow in their days', async () => {
		const { service } = setup();
		const month = (value: string, over: Record<string, unknown> = {}) =>
			write({
				tax: 'gst',
				form: 'drc03',
				status: 'correction_filed',
				period: { kind: 'month', month: value },
				returnType: 'GSTR-1',
				...over,
			}) as never;
		// NOW is in December: its month is still running.
		await expect(service.record(month('2026-12'), owner, NOW)).rejects.toMatchObject(dayRefusal('date_not_ended'));
		const row = await service.record(month('2025-10'), owner, NOW);
		await expect(service.edit(row.id, month('2026-12', { version: 0 }), owner, NOW)).rejects.toMatchObject(
			dayRefusal('date_not_ended'),
		);
		expect(await service.edit(row.id, month('2025-10', { version: 0 }), owner, NOW)).toMatchObject({
			period: { month: '2025-10' },
			version: 1,
		});
		// FY 2023-24 is ordered about once it is over, and appealed against from the order's day on.
		const ordered = (order: string, filedOn: string) =>
			service.record(
				write({ order: { date: order, reference: 'DIN on file' }, appeal: { filedOn, note: '' } }) as never,
				owner,
				NOW,
			);
		await expect(ordered('2024-03-31', '2024-05-01')).rejects.toMatchObject(dayRefusal('date_before_event'));
		await expect(ordered('2026-12-20', '2026-12-20')).rejects.toMatchObject(dayRefusal('gc_order_in_future'));
		await expect(ordered('2026-11-12', '2026-11-11')).rejects.toMatchObject(dayRefusal('gc_appeal_before_order'));
		await expect(ordered('2026-11-12', '2026-12-20')).rejects.toMatchObject(dayRefusal('gc_appeal_in_future'));
	});

	it('turns a save that lost a race into a conflict', async () => {
		const { service, register } = setup();
		const row = await service.record(write() as never, owner, NOW);
		register.save.mockRejectedValueOnce(new Error('gov_correction_changed'));
		await expect(service.edit(row.id, write({ version: 0 }) as never, owner, NOW)).rejects.toMatchObject({
			status: 409,
			response: refusal('gov_correction_changed'),
		});
		// A fault of the store is no refusal: MongoDB runs its step again by it.
		const fault = new Error('the disk is full');
		register.save.mockRejectedValueOnce(fault);
		await expect(service.edit(row.id, write({ version: 0 }) as never, owner, NOW)).rejects.toBe(fault);
	});
});

describe('adding a payment', () => {
	const protest = (over: Record<string, unknown> = {}) => ({
		kind: 'protest',
		split: { taxPaise: 2_400_000, interestPaise: 864_000, penaltyPaise: 1_200_000 },
		challan: 'BSR 0510308 / 00412',
		paidOn: '2026-12-06',
		version: 0,
		...over,
	});

	it('posts under protest on the challan’s day at the correction’s location, saved with its record (the picture’s sample)', async () => {
		const { service, ledger, audit } = setup();
		const row = await service.record(write() as never, owner, NOW);
		const paid = await service.pay(row.id, protest() as never, owner, NOW);
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			date: '2026-12-06',
			narration: 'Paid under protest against the FY 2023-24 assessment order (GC/26-27/0001)',
			source: { type: 'govCorrection', id: row.id, number: 'GC/26-27/0001' },
			lines: [
				{ ledger: { role: 'tax_paid_under_protest' }, locationId: 'loc_kol', debitPaise: 4_464_000 },
				{ ledger: { id: 'led_bank0' }, locationId: 'loc_kol', creditPaise: 4_464_000 },
			],
		});
		expect(ledger.post.mock.calls[0]?.[1]).toEqual({ session: 'tx' });
		expect(paid).toMatchObject({ status: 'under_appeal', figures: { disputed: { taxPaise: 9_600_000 } } });
		expect(paid.payments[0]).toMatchObject({
			journalNumber: 'JV/26-27/000411',
			lines: [{ role: 'tax_paid_under_protest' }, { role: 'bank', ledgerId: 'led_bank0' }],
		});
		expect(audit.append.mock.calls.at(-1)?.[0]).toMatchObject({
			action: 'govCorrection.payment',
			diffs: [],
			metadata: { kind: 'protest', on: '2026-12-06', journalNumber: 'JV/26-27/000411', totalPaise: 4_464_000 },
		});
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'tax_paid_under_protest',
			'Tax paid under protest',
			'loans_and_advances',
			'adm_owner',
		);
	});

	it('marks a filed correction paid when the demand is met, making its prior-period ledger under the group or its fallback', async () => {
		const { service, ledger, audit } = setup();
		const row = await service.record(
			write({
				tax: 'gst',
				form: 'drc03',
				status: 'open',
				period: { kind: 'month', month: '2025-10' },
				demand: { taxPaise: 1_800_000, interestPaise: 243_000 },
			}) as never,
			owner,
			NOW,
		);
		const paid = await service.pay(
			row.id,
			{
				kind: 'settle',
				split: { taxPaise: 1_800_000, interestPaise: 243_000 },
				challan: 'CPIN 25111900012345',
				paidOn: '2026-11-20',
				version: 0,
			} as never,
			owner,
			NOW,
		);
		expect(paid.status).toBe('paid');
		expect(ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'gst_earlier_periods',
			'GST for earlier periods',
			'indirect_expenses',
			'adm_owner',
		);
		expect(ledger.ensureRoleLedger).not.toHaveBeenCalledWith(
			'interest_on_taxes',
			expect.anything(),
			expect.anything(),
			expect.anything(),
		);
		expect(audit.append.mock.calls.at(-1)?.[0]).toMatchObject({
			diffs: [{ field: 'status', before: 'open', after: 'paid' }],
		});
		const withGroup = setup({ priorGroup: true });
		const other = await withGroup.service.record(
			write({ tax: 'tds', form: 'tds_correction', status: 'open', demand: { taxPaise: 500 } }) as never,
			owner,
			NOW,
		);
		await withGroup.service.pay(
			other.id,
			{ kind: 'settle', split: { taxPaise: 500 }, challan: 'C', paidOn: '2026-12-01', version: 0 } as never,
			owner,
			NOW,
		);
		expect(withGroup.ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'tds_earlier_periods',
			'TDS for earlier periods',
			'prior_period_items',
			'adm_owner',
		);
	});

	it('leaves a proprietor’s drawings to the chart that has it', async () => {
		const { service, ledger } = setup({ kind: 'proprietorship' });
		const row = await service.record(write({ status: 'open', appeal: null }) as never, owner, NOW);
		await service.pay(
			row.id,
			{ kind: 'settle', split: { taxPaise: 100 }, challan: 'C', paidOn: '2026-12-01', version: 0 } as never,
			owner,
			NOW,
		);
		expect(ledger.ensureRoleLedger).not.toHaveBeenCalled();
		expect(ledger.post.mock.calls[0]?.[0]).toMatchObject({
			lines: [{ ledger: { role: 'drawings' } }, { ledger: { id: 'led_bank0' } }],
		});
	});

	it('chooses the bank: the one given, the books’ only one, or none it can tell', async () => {
		const two = setup({ banks: 2 });
		const row = await two.service.record(write() as never, owner, NOW);
		await expect(two.service.pay(row.id, protest() as never, owner, NOW)).rejects.toMatchObject({
			response: refusal('payment_choose_bank_ledger'),
		});
		await expect(
			two.service.pay(row.id, protest({ bankLedgerId: 'led_int' }) as never, owner, NOW),
		).rejects.toMatchObject({
			response: refusal('payment_needs_a_bank_ledger'),
		});
		const paid = await two.service.pay(row.id, protest({ bankLedgerId: 'led_bank1' }) as never, owner, NOW);
		expect(paid.payments[0]?.bankLedgerId).toBe('led_bank1');
		const none = setup({ banks: 0 });
		const other = await none.service.record(write() as never, owner, NOW);
		await expect(none.service.pay(other.id, protest() as never, owner, NOW)).rejects.toMatchObject({
			response: refusal('payment_needs_a_bank_ledger'),
		});
	});

	it('refuses a stale version, a payment the rules refuse, and a location the person may not see', async () => {
		const { service } = setup();
		const row = await service.record(write() as never, owner, NOW);
		await expect(service.pay(row.id, protest({ version: 9 }) as never, owner, NOW)).rejects.toBeInstanceOf(
			ConflictException,
		);
		await expect(service.pay(row.id, protest({ paidOn: '2026-12-20' }) as never, owner, NOW)).rejects.toMatchObject(
			dayRefusal('gc_paid_in_future'),
		);
		// A refund before any decision: nothing is due back.
		await expect(service.pay(row.id, protest({ kind: 'refund' }) as never, owner, NOW)).rejects.toMatchObject({
			response: refusal('gc_no_refund_due'),
		});
		await expect(service.pay(row.id, protest() as never, limited, NOW)).rejects.toBeInstanceOf(ForbiddenException);
	});

	it('pays what the decision left against Tax demands payable, and takes a refund off Tax refunds due', async () => {
		const { service, ledger } = setup();
		const row = await service.record(write() as never, owner, NOW);
		await service.pay(row.id, protest() as never, owner, NOW);
		const upheld = await service.decide(
			row.id,
			{ outcome: 'upheld', decidedOn: '2026-12-15', version: 1 } as never,
			owner,
			NOW,
		);
		expect(upheld.figures.payablePaise).toBe(17_856_000);
		const rest = await service.pay(
			row.id,
			{
				kind: 'settle',
				split: { taxPaise: 17_856_000 },
				challan: 'BSR 0510308 / 00511',
				paidOn: '2026-12-18',
				version: 2,
			} as never,
			owner,
			NOW,
		);
		expect(rest).toMatchObject({ status: 'closed', payments: [{}, { against: 'decision' }] });
		expect(ledger.post.mock.calls.at(-1)?.[0]).toMatchObject({
			narration: 'Paid what the appeal decided on the FY 2023-24 assessment order (GC/26-27/0001)',
			lines: [{ ledger: { role: 'tax_demands_payable' } }, { ledger: { id: 'led_bank0' } }],
		});
		const won = setup();
		const second = await won.service.record(write() as never, owner, NOW);
		await won.service.pay(second.id, protest() as never, owner, NOW);
		const decided = await won.service.decide(
			second.id,
			{ outcome: 'won', decidedOn: '2026-12-15', version: 1 } as never,
			owner,
			NOW,
		);
		expect(decided).toMatchObject({ status: 'open', figures: { refundDuePaise: 4_464_000 } });
		const back = await won.service.pay(
			second.id,
			{
				kind: 'refund',
				split: { taxPaise: 4_464_000 },
				refundInterestPaise: 25_000,
				challan: 'Refund 77',
				paidOn: '2026-12-18',
				version: 2,
			} as never,
			owner,
			NOW,
		);
		expect(back.status).toBe('closed');
		expect(won.ledger.ensureRoleLedger).toHaveBeenCalledWith(
			'interest_on_tax_refunds',
			'Interest on tax refunds',
			'indirect_incomes',
			'adm_owner',
		);
	});
});

describe('recording the decision', () => {
	it('books what it keeps against the protest money in one transaction, the rest to pay', async () => {
		const { service, ledger, audit } = setup();
		const row = await service.record(write() as never, owner, NOW);
		await service.pay(
			row.id,
			{
				kind: 'protest',
				split: { taxPaise: 2_400_000 },
				challan: 'C',
				paidOn: '2026-12-06',
				version: 0,
			} as never,
			owner,
			NOW,
		);
		const partly = await service.decide(
			row.id,
			{
				outcome: 'partly',
				decidedOn: '2026-12-15',
				reference: 'CIT(A) order 41',
				upheld: { taxPaise: 6_000_000 },
				version: 1,
			} as never,
			owner,
			NOW,
		);
		expect(partly).toMatchObject({
			status: 'open',
			decision: { outcome: 'partly', journalNumber: 'JV/26-27/000412', upheld: { taxPaise: 6_000_000 } },
			figures: { payablePaise: 3_600_000 },
		});
		expect(ledger.post.mock.calls.at(-1)?.[0]).toMatchObject({
			date: '2026-12-15',
			narration: 'Appeal decided, partly upheld: the FY 2023-24 assessment order (GC/26-27/0001)',
		});
		expect(audit.append.mock.calls.at(-1)?.[0]).toMatchObject({
			action: 'govCorrection.decision',
			diffs: [{ field: 'status', before: 'under_appeal', after: 'open' }],
			metadata: { upheldPaise: 6_000_000, protestPaise: 2_400_000, payablePaise: 3_600_000, refundDuePaise: 0 },
		});
	});

	it('posts nothing when nothing is kept and nothing was paid, and closes it', async () => {
		const { service, ledger } = setup();
		const row = await service.record(write() as never, owner, NOW);
		const won = await service.decide(
			row.id,
			{ outcome: 'won', decidedOn: '2026-12-15', version: 0 } as never,
			owner,
			NOW,
		);
		expect(won).toMatchObject({
			status: 'closed',
			decision: { journalVoucherId: null, journalNumber: null, lines: [] },
		});
		expect(ledger.post).not.toHaveBeenCalled();
	});

	it('refuses a stale version, a decision the rules refuse, and a location the person may not see', async () => {
		const { service } = setup();
		const row = await service.record(write() as never, owner, NOW);
		await expect(
			service.decide(row.id, { outcome: 'won', decidedOn: '2026-12-15', version: 4 } as never, owner, NOW),
		).rejects.toBeInstanceOf(ConflictException);
		await expect(
			service.decide(row.id, { outcome: 'won', decidedOn: '2026-12-01', version: 0 } as never, owner, NOW),
		).rejects.toMatchObject(dayRefusal('gc_decided_before_appeal'));
		await expect(
			service.decide(row.id, { outcome: 'won', decidedOn: '2026-12-15', version: 0 } as never, limited, NOW),
		).rejects.toBeInstanceOf(ForbiddenException);
		// Decided once: it is no longer under appeal.
		const won = { outcome: 'won', decidedOn: '2026-12-15' };
		const { version } = await service.decide(row.id, { ...won, version: 0 } as never, owner, NOW);
		await expect(service.decide(row.id, { ...won, version } as never, owner, NOW)).rejects.toMatchObject({
			response: refusal('gc_not_under_appeal'),
		});
	});
});

describe('the controller', () => {
	it('hands every route to the service, with reading, changing and deciding each behind its permission', async () => {
		const service = {
			list: vi.fn(async () => 'list'),
			record: vi.fn(async () => 'record'),
			get: vi.fn(async () => 'get'),
			edit: vi.fn(async () => 'edit'),
			pay: vi.fn(async () => 'pay'),
			decide: vi.fn(async () => 'decide'),
		};
		const controller = new GovCorrectionsController(service as never);
		expect(await controller.list({ filter: 'all' })).toBe('list');
		expect(await controller.record(write() as never, owner)).toBe('record');
		expect(await controller.get('gc_1')).toBe('get');
		expect(await controller.edit('gc_1', write() as never, owner)).toBe('edit');
		expect(await controller.pay('gc_1', {} as never, owner)).toBe('pay');
		expect(await controller.decide('gc_1', {} as never, owner)).toBe('decide');
		const reflector = new Reflector();
		const permission = (name: keyof GovCorrectionsController) =>
			reflector.get<string[]>(PERMISSIONS_KEY, GovCorrectionsController.prototype[name] as never);
		expect(permission('list')).toEqual(['accounts.index']);
		expect(permission('get')).toEqual(['accounts.index']);
		expect(permission('record')).toEqual(['accounts.post']);
		expect(permission('edit')).toEqual(['accounts.post']);
		expect(permission('pay')).toEqual(['accounts.post']);
		expect(permission('decide')).toEqual(['accounts.lock']);
		expect(GovCorrectionsModule).toBeDefined();
	});
});
