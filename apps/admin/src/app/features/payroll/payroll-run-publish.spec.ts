import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import { PayrollRunPage } from './payroll-run-page';

import type { PayrollRun } from '@saha-textile/contracts';

/**
 * Publish (brief 26 PE1, PE3, PE4): first whether the month can be posted today; then approve and post a draft
 * together; with edited payslips, what changed before that, then whether to keep the new figures as the salary from next
 * month. The answer goes to the API with the approval, and the API keeps the figures.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

const row = (employeeId: string, over: Record<string, unknown> = {}) => ({
	employeeId,
	name: 'Asha Das',
	locationId: 'l1',
	paidDays: 30,
	grossPaise: 3_200_000,
	pfEmployeePaise: 192_000,
	esiEmployeePaise: 0,
	ptPaise: 20_000,
	tdsPaise: 0,
	advancePaise: 0,
	netPaise: 2_988_000,
	...over,
});
const run = (over: Record<string, unknown> = {}) => ({
	month: '2026-11',
	status: 'draft',
	rows: [row('e1', { stateCode: '19' }), row('e2', { name: 'Rafiq Ali', locationId: 'l9' })],
	version: 3,
	voucherId: null,
	payVoucherId: null,
	...over,
});

interface Options {
	permissions?: string[];
	answers?: unknown[];
	gateway?: Record<string, unknown>;
	/** Words of the English file a case reads; none otherwise, so a key stands for itself. */
	words?: Record<string, string>;
}

/** The run page with its pop-ups answered in turn: true, false, null, or 'dismissed'. */
async function opened(current: ReturnType<typeof run>, options: Options = {}) {
	TestBed.resetTestingModule();
	const answers = [...(options.answers ?? [])];
	const asked: unknown[] = [];
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const gateway = {
		run: vi.fn(() => of(current)),
		attendance: vi.fn(() => of({ lockedAt: '2026-12-01T05:30:00.000Z' })),
		prepare: vi.fn(() => of(current)),
		step: vi.fn((_month: string, body: { to: string; version: number }) =>
			of({ ...current, status: body.to, version: body.version + 1 }),
		),
		...options.gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			PayrollRunPage,
			TranslocoTestingModule.forRoot({
				langs: { en: options.words ?? PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: PayrollGateway, useValue: gateway },
			dayLimits('2026-12-20').provider,
			{ provide: LedgerGateway, useValue: { chart: vi.fn(() => of({ groups: [], ledgers: [] })) } },
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of([{ id: 'l1', name: 'Barasat', active: true }])) },
			},
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(
						options.permissions ?? ['payroll.index', 'payroll.edit', 'payroll.approve', 'payroll.post'],
					),
				},
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn(() => {
						const answer = answers.shift();
						return {
							componentInstance: { start: (ask: unknown) => asked.push(ask) },
							result:
								answer === 'dismissed'
									? Promise.reject(new Error('dismissed'))
									: Promise.resolve(answer),
						};
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(PayrollRunPage);
	fixture.detectChanges();
	await settle(fixture);
	return { fixture, page: fixture.componentInstance, gateway, notifier, asked };
}

const el = <T extends HTMLElement = HTMLElement>(fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as T | null;

const byRules = {
	headsPaise: { basic: 1_000_000, special: 500_000 },
	grossPaise: 2_000_000,
	pfEmployeePaise: 120_000,
	pfEmployerPaise: 120_000,
	esiEmployeePaise: 15_000,
	esiEmployerPaise: 65_000,
	ptPaise: 15_000,
	tdsPaise: 100_000,
	advancePaise: 50_000,
	netPaise: 1_700_000,
};
/** Asha's basic raised, a head added and special dropped, a bonus added, PF, tax, TDS and the advance changed. */
const editedRow = () =>
	row('e1', {
		stateCode: '19',
		headsPaise: { basic: 1_100_000, other: 50_000 },
		pfEmployeePaise: 132_000,
		esiEmployeePaise: 15_000,
		ptPaise: 20_000,
		tdsPaise: 0,
		advancePaise: 0,
		netPaise: 1_983_000,
		byRules,
		edits: {
			heads: { basic: 1_100_000 },
			added: [{ id: 'la', kind: 'taxable', name: 'Festival bonus', paise: 200_000, oneOff: true }],
			deductions: { tds: 0 },
			reasons: { basic: 'Promoted', tds: 'Rent proof' },
		},
	});
const editedRun = () => run({ rows: [editedRow(), row('e2', { name: 'Rafiq Ali', stateCode: '19' })] });
const asRun = (r: unknown) => r as PayrollRun;

describe('what changed on the edited payslips (PE3)', () => {
	it('lists each changed line by the rules and now, the added lines and the net, for edited payslips only', async () => {
		const { page } = await opened(editedRun());
		const money = page.money;
		expect(page.changes(asRun(editedRun()))).toEqual([
			`Asha Das · payroll_head_basic: ${money(1_000_000)} → ${money(1_100_000)}`,
			`Asha Das · payroll_head_special: ${money(500_000)} → ${money(0)}`,
			`Asha Das · payroll_head_other: ${money(0)} → ${money(50_000)}`,
			`Asha Das · Festival bonus (pe_kind_taxable): ${money(200_000)}`,
			`Asha Das · pe_deduction_pf: ${money(120_000)} → ${money(132_000)}`,
			`Asha Das · pe_deduction_pt: ${money(15_000)} → ${money(20_000)}`,
			`Asha Das · pe_deduction_tds: ${money(100_000)} → ${money(0)}`,
			`Asha Das · pe_deduction_advance: ${money(50_000)} → ${money(0)}`,
			`Asha Das · pe_net: ${money(1_700_000)} → ${money(1_983_000)}`,
		]);
	});

	it('names only what the edit changed on a payslip with arrears and an extra day, its net the payslip’s (payfix)', async () => {
		// The run paid ₹3,000 of arrears and ₹666.67 for an extra day; a ₹1,000 one-off line moved ESI and the net only.
		const heads = { basic: 1_000_000, hra: 500_000, special: 500_000 };
		const asRuled = {
			...byRules,
			headsPaise: heads,
			grossPaise: 2_366_667,
			pfEmployeePaise: 144_000,
			esiEmployeePaise: 17_800,
			netPaise: 2_039_567,
			pfWagesPaise: 1_200_000,
		};
		const edited = row('e1', {
			stateCode: '19',
			headsPaise: heads,
			grossPaise: 2_466_667,
			pfEmployeePaise: 144_000,
			esiEmployeePaise: 18_600,
			ptPaise: 15_000,
			tdsPaise: 100_000,
			advancePaise: 50_000,
			netPaise: 2_138_767,
			arrearsPaise: 300_000,
			extraDayPaise: 66_667,
			lwfEmployeePaise: 300,
			byRules: asRuled,
			edits: {
				heads: {},
				added: [{ id: 'lp', kind: 'taxable', name: 'Puja incentive', paise: 100_000, oneOff: true }],
				deductions: {},
				reasons: {},
			},
		});
		const { page } = await opened(editedRun());
		const money = page.money;
		expect(page.changes(asRun(run({ rows: [edited] })))).toEqual([
			`Asha Das · Puja incentive (pe_kind_taxable): ${money(100_000)}`,
			`Asha Das · pe_deduction_esi: ${money(17_800)} → ${money(18_600)}`,
			`Asha Das · pe_net: ${money(2_039_567)} → ${money(2_138_767)}`,
		]);
	});

	it('lists nothing for a row edited without the rules’ payslip, and reads a row with no heads as none', async () => {
		const { page } = await opened(editedRun());
		expect(page.changes(asRun(run({ rows: [{ ...editedRow(), byRules: undefined }] })))).toEqual([]);
		const noHeads = run({ rows: [{ ...editedRow(), headsPaise: undefined }] });
		expect(page.changes(asRun(noHeads)).slice(0, 2)).toEqual([
			`Asha Das · payroll_head_basic: ${page.money(1_000_000)} → ${page.money(0)}`,
			`Asha Das · payroll_head_special: ${page.money(500_000)} → ${page.money(0)}`,
		]);
	});
});

/** A posting's answer: one person refused, one the run doesn't hold, and one whose figures were kept. */
const NOT_KEPT = {
	...run({ status: 'posted' }),
	kept: [
		{ employeeId: 'e1', ok: false, problem: 'revision_not_after_last' },
		{ employeeId: 'e9', ok: false, problem: null },
		{ employeeId: 'e2', ok: true, problem: null },
	],
};

describe('Publish (PE1, PE3, PE4)', () => {
	it('offers Publish on a draft to someone who may lock the books, held with no rows or a State missing', async () => {
		const { fixture } = await opened(run());
		expect(el<HTMLButtonElement>(fixture, '#run_publish')?.disabled).toBe(false);
		const empty = await opened(run({ rows: [] }));
		expect(el<HTMLButtonElement>(empty.fixture, '#run_publish')?.disabled).toBe(true);
		const missing = await opened(run({ statesMissing: ['27'] }));
		expect(el<HTMLButtonElement>(missing.fixture, '#run_publish')?.disabled).toBe(true);
		const editor = await opened(run(), { permissions: ['payroll.index', 'payroll.edit'] });
		expect(el(editor.fixture, '#run_publish')).toBeNull();
		const approved = await opened(run({ status: 'approved' }));
		expect(el(approved.fixture, '#run_publish')).toBeNull();
	});

	it('approves and posts a run with no edited payslips at once, asking nothing', async () => {
		const { fixture, page, gateway, notifier, asked } = await opened(run());
		el<HTMLButtonElement>(fixture, '#run_publish')?.click();
		await settle(fixture);
		expect(asked).toEqual([]);
		expect(gateway.step.mock.calls).toEqual([
			[page.month(), { to: 'approved', version: 3, publish: { keepFigures: [] } }],
			[page.month(), { to: 'posted', version: 4 }],
		]);
		expect([notifier.showSuccess.mock.calls, page.busy()]).toEqual([[['pe_published']], false]);
	});

	it('says why a month can’t be posted yet before it asks or approves anything, as the API answers at that moment', async () => {
		const held = { ...editedRun(), postHold: { code: 'payroll_month_not_over', params: { month: '2026-11' } } };
		const { fixture, page, gateway, notifier, asked } = await opened(editedRun(), { answers: [true, true] });
		// The page was read earlier: the answer is asked again on the press.
		gateway.run.mockReturnValue(of(held) as never);
		el<HTMLButtonElement>(fixture, '#run_publish')?.click();
		await settle(fixture);
		expect(notifier.showError.mock.calls).toEqual([
			[
				"November 2026 isn't over yet. Its payroll can be posted from the month's last day on, or earlier once only days off are left for everyone on the run.",
			],
		]);
		expect([asked, gateway.step.mock.calls, page.busy()]).toEqual([[], [], false]);
		// The books' own reason keeps the books' words; and on the day itself it goes through.
		gateway.run.mockReturnValue(
			of({ ...held, postHold: { code: 'voucher_problem:period_locked', params: {} } }) as never,
		);
		await page.publish(asRun(editedRun()));
		expect(notifier.showError).toHaveBeenLastCalledWith('That month is locked.');
		gateway.run.mockReturnValue(of({ ...held, postHold: null }) as never);
		await page.publish(asRun(editedRun()));
		expect([asked.length, gateway.step.mock.calls.length]).toEqual([2, 2]);
	});

	it('says that a draft went out of date since the page was read, and for whom, before it asks or approves anything', async () => {
		const { fixture, page, gateway, notifier, asked } = await opened(editedRun(), {
			answers: [true, true],
			words: {
				payroll_problem_payroll_prepare_again: 'Prepare it again.',
				payroll_run_out_of_date_people: 'It would change for {{names}}.',
			},
		});
		const publish = el<HTMLButtonElement>(fixture, '#run_publish');
		expect(publish?.disabled).toBe(false);
		const asha = { employeeId: 'e1', name: 'Asha Das', netPaise: 18_070_00, netNowPaise: 17_790_00 };
		gateway.run.mockReturnValue(of({ ...editedRun(), postHold: null, outOfDate: [asha] }) as never);
		publish?.click();
		await settle(fixture);
		const m = page.money;
		expect(notifier.showError.mock.calls).toEqual([
			[`Prepare it again. It would change for Asha Das (${m(18_070_00)} → ${m(17_790_00)}).`],
		]);
		expect([asked, gateway.step.mock.calls, page.busy()]).toEqual([[], [], false]);
		// Read again by then, the page holds the button itself.
		expect(publish?.disabled).toBe(true);
		// Nobody's pay differs, only the run's own figures: it names no one.
		gateway.run.mockReturnValue(of({ ...editedRun(), postHold: null, outOfDate: [] }) as never);
		await page.publish(asRun(editedRun()));
		expect(notifier.showError).toHaveBeenLastCalledWith('Prepare it again.');
		expect([asked, gateway.step.mock.calls]).toEqual([[], []]);
		// Prepared again: both questions, then it goes through.
		gateway.run.mockReturnValue(of({ ...editedRun(), postHold: null, outOfDate: null }) as never);
		await page.publish(asRun(editedRun()));
		expect([asked.length, gateway.step.mock.calls.length]).toEqual([2, 2]);
	});

	it('shows what changed first, and changes nothing when that is cancelled or the next question is closed', async () => {
		for (const answers of [[false], ['dismissed'], [true, 'dismissed'], [true, null]]) {
			const { page, gateway, asked } = await opened(editedRun(), { answers });
			await page.publish(asRun(editedRun()));
			expect(gateway.step, JSON.stringify(answers)).not.toHaveBeenCalled();
			expect(asked[0]).toEqual({
				icon: 'ri-file-list-3-line',
				title: 'pe_publish_title',
				body: 'pe_publish_body_one',
				params: { n: 1 },
				yes: 'pe_ok',
				items: page.changes(asRun(editedRun())),
			});
		}
	});

	it('counts the payslips whose figures changed: one has a sentence of its own', async () => {
		const both = run({ rows: [editedRow(), { ...editedRow(), employeeId: 'e2', name: 'Rafiq Ali' }] });
		const { page, asked } = await opened(both, { answers: [false] });
		await page.publish(asRun(both));
		expect(asked[0]).toMatchObject({ body: 'pe_publish_body', params: { n: 2 } });
	});

	it('publishes as edited on No, and keeps the new figures from next month on Yes, naming anyone refused', async () => {
		const no = await opened(editedRun(), { answers: [true, false] });
		await no.page.publish(asRun(editedRun()));
		expect(no.asked[1]).toEqual({
			icon: 'ri-save-line',
			title: 'pe_keep_title',
			body: 'pe_keep_body',
			yes: 'yes',
			no: 'no',
			items: ['Asha Das'],
		});
		expect(no.gateway.step.mock.calls[0]?.[1]).toMatchObject({ publish: { keepFigures: [] } });
		expect(no.notifier.showSuccess).toHaveBeenCalledWith('pe_published');
		const yes = await opened(editedRun(), {
			answers: [true, true],
			gateway: {
				step: vi.fn((_month: string, body: { to: string }) => of(body.to === 'posted' ? NOT_KEPT : run())),
			},
		});
		await yes.page.publish(asRun(editedRun()));
		expect(yes.gateway.step.mock.calls[0]?.[1]).toMatchObject({ publish: { keepFigures: ['e1'] } });
		expect(yes.notifier.showError.mock.calls).toEqual([
			['Asha Das: A revision must start after the last one.'],
			["e9: That didn't go through. Try again."],
		]);
		expect(yes.notifier.showSuccess).toHaveBeenCalledWith('pe_published');
	});

	it('names whoever a later Post couldn’t keep the figures of', async () => {
		const { fixture, notifier } = await opened(run({ status: 'approved', keepFigures: ['e1'] }), {
			gateway: { step: vi.fn(() => of(NOT_KEPT)) },
		});
		el<HTMLButtonElement>(fixture, '#run_post')?.click();
		await settle(fixture);
		expect(notifier.showError.mock.calls).toEqual([
			['Asha Das: A revision must start after the last one.'],
			["e9: That didn't go through. Try again."],
		]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('payroll_run_posted');
	});

	it('asks about next month’s figures only of someone who may edit payroll', async () => {
		const { page, gateway, asked } = await opened(editedRun(), {
			permissions: ['payroll.index', 'payroll.approve', 'payroll.post'],
			answers: [true],
		});
		await page.publish(asRun(editedRun()));
		expect(asked).toHaveLength(1);
		expect(gateway.step.mock.calls[0]?.[1]).toMatchObject({ publish: { keepFigures: [] } });
	});

	it('names a refusal to approve or post, and frees the page', async () => {
		const { page, notifier } = await opened(run(), {
			gateway: { step: vi.fn(() => throwError(() => ({ error: { message: 'payroll_attendance_not_locked' } }))) },
		});
		await page.publish(asRun(run()));
		expect(notifier.showError).toHaveBeenCalledWith("Lock the month's attendance first.");
		expect([notifier.showSuccess.mock.calls.length, page.busy()]).toEqual([0, false]);
	});

	it('names the person and the amounts when a run takes more of an advance than is due', async () => {
		const refused = {
			error: {
				error: {
					issues: [
						{
							code: 'payroll_advance_over',
							message: 'payroll_advance_over',
							params: { name: 'Asha Das', askedINR: 1200.5, dueINR: 1000 },
						},
					],
				},
			},
		};
		const { page, notifier } = await opened(run(), {
			gateway: { step: vi.fn(() => throwError(() => refused)) },
			words: { payroll_problem_payroll_advance_over: '{{name}}: {{askedINR}} asked, {{dueINR}} due' },
		});
		await page.publish(asRun(run()));
		expect(notifier.showError).toHaveBeenCalledWith('Asha Das: ₹1,200.50 asked, ₹1,000 due');
	});

	it('offers Approve to who may approve, Publish to who may post as well, held while a payslip has a blocking check', async () => {
		const approver = await opened(run(), { permissions: ['payroll.index', 'payroll.approve'] });
		expect(el(approver.fixture, '#run_approve')).not.toBeNull();
		expect(el(approver.fixture, '#run_publish')).toBeNull();
		const postOnly = await opened(run(), { permissions: ['payroll.index', 'payroll.post'] });
		expect([el(postOnly.fixture, '#run_approve'), el(postOnly.fixture, '#run_publish')]).toEqual([null, null]);
		const checked = run({
			rows: [
				row('e1', { stateCode: '19', checks: [{ code: 'reason_needed', blocking: false, line: 'basic' }] }),
				row('e2', { name: 'Rafiq Ali', stateCode: '19' }),
			],
		});
		const warned = await opened(checked);
		expect(warned.page.blocked(asRun(checked))).toBe(false);
		expect(el<HTMLButtonElement>(warned.fixture, '#run_approve')?.disabled).toBe(false);
		const held = run({
			rows: [row('e1', { stateCode: '19', checks: [{ code: 'pf_below_law', blocking: true, line: 'pf' }] })],
		});
		const blocked = await opened(held);
		expect(blocked.page.blocked(asRun(held))).toBe(true);
		expect([
			el<HTMLButtonElement>(blocked.fixture, '#run_approve')?.disabled,
			el<HTMLButtonElement>(blocked.fixture, '#run_publish')?.disabled,
		]).toEqual([true, true]);
	});
});
