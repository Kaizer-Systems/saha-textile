import { BadRequestException } from '@nestjs/common';
import { IncrementPlanWrite, IncrementRowsInput } from '@saha-textile/contracts';
import { describe, expect, it, vi } from 'vitest';

import { accountsRefusal } from '../src/ledger/accounts-refusal';
import { IncrementsController, IncrementsService } from '../src/payroll/increments';
import { dateRulesOver, refusedDay } from './date-rules-memory';
import { plainSteps } from './plain-steps';

/** Brief 26 SR3: plans saved by name, a cycle's rows worked out, and Accept keeping each row's refusal on it. */
const at = '2026-11-26T06:00:00.000Z';
const side = (ctcMonthINR: number) => ({ ctcMonthINR });
const checks = [{ code: 'below_minimum_wage' as const, blocking: false, inr: 500 }];

function build() {
	const stored = new Map<string, unknown>();
	const plans = {
		list: vi.fn(async () => [...stored.values()]),
		get: vi.fn(async (id: string) => stored.get(id) ?? null),
		save: vi.fn(async (p: { id: string }) => {
			stored.set(p.id, p);
			return p;
		}),
		delete: vi.fn(async (id: string) => void stored.delete(id)),
	};
	const revisions = {
		preview: vi.fn(async (id: string) => ({
			now: side(30_000),
			next: side(id === 'emp_amit' ? 30_750 : 32_400),
			changePct: id === 'emp_amit' ? 2.5 : 8,
			checks: id === 'emp_amit' ? checks : [],
		})),
		acceptRow: vi.fn(async (id: string) => {
			if (id === 'emp_rina') throw new BadRequestException(accountsRefusal('revision_decrease_needs_agreement'));
			if (id === 'emp_down') throw new Error('disk full');
			return {};
		}),
	};
	const service = new IncrementsService(plans as never, revisions as never, plainSteps, dateRulesOver());
	return { service, plans, revisions };
}
const rows = (ids: string[]) =>
	IncrementRowsInput.parse({
		from: '2027-04-01',
		reason: 'April 2027 cycle',
		rows: ids.map((employeeId) => ({ employeeId, way: { kind: 'percent', pct: 8 }, rating: 'A' })),
	});

describe('increment plans (SR3)', () => {
	it('keeps a plan by its name: the same name again replaces it, whatever its case', async () => {
		const { service } = build();
		const write = IncrementPlanWrite.parse({
			name: 'Store staff 2027',
			kind: 'rating',
			bands: [
				{ rating: 'A+', pct: 12 },
				{ rating: 'A', pct: 8 },
			],
			expectedUpdatedAt: null,
		});
		const first = await service.savePlan(write, new Date(at));
		expect(first).not.toHaveProperty('expectedUpdatedAt');
		// The page as it was read before that save.
		const other = { ...write, name: ' store staff 2027 ' };
		await expect(service.savePlan(other)).rejects.toMatchObject({
			response: { issues: [{ code: 'stale_revision', path: ['expectedUpdatedAt'] }] },
		});
		const again = await service.savePlan({ ...other, expectedUpdatedAt: at }, new Date(at));
		expect(again.id).toBe(first.id);
		expect(first).toMatchObject({ id: expect.stringMatching(/^inc_[0-9a-f]{16}$/), updatedAt: at });
		expect(await service.plansList()).toHaveLength(1);
		await service.deletePlan(first.id);
		expect(await service.plansList()).toEqual([]);
	});
});

describe('a cycle (SR3)', () => {
	it('works out each row as SR2 does: the CTC a year now and new, the change a month, the checks', async () => {
		const { service, revisions } = build();
		expect(await service.preview(rows(['emp_priya', 'emp_amit']))).toEqual([
			{
				employeeId: 'emp_priya',
				ctcYearNowINR: 360_000,
				ctcYearNewINR: 388_800,
				changeMonthINR: 2_400,
				changePct: 8,
				checks: [],
				// Not dated back to a month already paid: no arrears, and no extra days to ask about.
				arrearsINR: 0,
				extraDays: [],
				extraINR: 0,
				paidIn: '',
			},
			{
				employeeId: 'emp_amit',
				ctcYearNowINR: 360_000,
				ctcYearNewINR: 369_000,
				changeMonthINR: 750,
				changePct: 2.5,
				checks,
				arrearsINR: 0,
				extraDays: [],
				extraINR: 0,
				paidIn: '',
			},
		]);
		expect(revisions.preview).toHaveBeenCalledWith('emp_priya', {
			way: { kind: 'percent', pct: 8 },
			from: '2027-04-01',
			templateId: null,
			typed: {},
			lockCtc: true,
			reason: 'April 2027 cycle',
			agreed: false,
		});
	});

	it('gives a row its own day when the cycle’s can’t be theirs, worked out and accepted from it', async () => {
		const { service, revisions } = build();
		const cycle = rows(['emp_priya', 'emp_amit']);
		const input = { ...cycle, rows: cycle.rows.map((row, i) => (i ? { ...row, from: '2027-04-16' } : row)) };
		await service.preview(input);
		await service.accept(input, undefined, new Date(at));
		const days = [
			['emp_priya', '2027-04-01'],
			['emp_amit', '2027-04-16'],
		];
		const asked = (calls: unknown[][]) => calls.map(([id, asks]) => [id, (asks as { from: string }).from]);
		expect(asked(revisions.preview.mock.calls)).toEqual(days);
		expect(asked(revisions.acceptRow.mock.calls)).toEqual(days);
	});

	it('accepts each row, keeping a refusal or a failure on its row and going on', async () => {
		const { service } = build();
		expect(await service.accept(rows(['emp_priya', 'emp_rina', 'emp_down']), undefined, new Date(at))).toEqual([
			{ employeeId: 'emp_priya', ok: true, problem: null },
			{ employeeId: 'emp_rina', ok: false, problem: 'revision_decrease_needs_agreement' },
			{ employeeId: 'emp_down', ok: false, problem: 'failed' },
		]);
	});

	it('refuses a day no cycle can start on before any row is saved, whoever sends it', async () => {
		const { service, revisions } = build();
		const from = (day: string) =>
			refusedDay(service.accept({ ...rows(['emp_priya']), from: day }, undefined, new Date(at)));
		// 26 November 2026: plans go a year ahead.
		expect(await from('2027-11-26')).toBe('taken');
		expect(revisions.acceptRow).toHaveBeenCalledTimes(1);
		expect(await from('2027-11-27')).toMatchObject({
			code: 'date_beyond_horizon',
			path: 'from',
			field: 'payChange.from',
			last: '2027-11-26',
		});
		expect(revisions.acceptRow).toHaveBeenCalledTimes(1);
	});

	it('hands each route to the service', () => {
		const svc = { plansList: vi.fn(), savePlan: vi.fn(), deletePlan: vi.fn(), preview: vi.fn(), accept: vi.fn() };
		const c = new IncrementsController(svc as never);
		const body = rows(['emp_priya']);
		c.plans();
		c.savePlan({ name: 'x' } as never);
		c.deletePlan('inc_1');
		c.preview(body);
		c.accept(body, { userId: 'adm_acc' } as never);
		expect(svc.deletePlan).toHaveBeenCalledWith('inc_1');
		expect(svc.accept).toHaveBeenCalledWith(body, { userId: 'adm_acc' });
		expect([svc.plansList, svc.savePlan, svc.preview].map((f) => f.mock.calls.length)).toEqual([1, 1, 1]);
	});
});
