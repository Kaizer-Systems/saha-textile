// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GovCorrectionsGateway } from '@core/accounts/gov-corrections.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { GovCorrectionPage, historyRows } from './gov-correction-page';

import type { GovCorrectionView } from '@saha-textile/contracts';

/** One correction (E7b, picture g2-correction): its figures, entries, history, Add a payment and Record the decision. */

const zero = { taxPaise: 0, interestPaise: 0, lateFeePaise: 0, penaltyPaise: 0 };
const protest = { taxPaise: 2_400_000, interestPaise: 864_000, lateFeePaise: 0, penaltyPaise: 1_200_000 };
const view = (over: Partial<GovCorrectionView> = {}): GovCorrectionView =>
	({
		id: 'gc_1',
		number: 'GC/26-27/0001',
		tax: 'income_tax',
		form: 'assessment_order',
		period: { kind: 'year', year: '2023-24' },
		returnType: null,
		foundBy: 'department',
		order: { date: '2026-11-12', reference: 'DIN on file' },
		whatWasWrong: 'Cash deposits of ₹4,00,000 not explained',
		demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, lateFeePaise: 0, penaltyPaise: 6_000_000 },
		status: 'under_appeal',
		appeal: { filedOn: '2026-12-05', note: 'the share the law asks paid under protest' },
		locationId: 'loc_kol',
		payments: [],
		decision: null,
		version: 1,
		belongsTo: 'FY 2023-24',
		figures: {
			demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, lateFeePaise: 0, penaltyPaise: 6_000_000 },
			settled: zero,
			protest,
			disputed: { taxPaise: 9_600_000, interestPaise: 3_456_000, lateFeePaise: 0, penaltyPaise: 4_800_000 },
			leftPaise: 0,
			payablePaise: 0,
			refundDuePaise: 0,
		},
		yearState: 'finalised',
		locationName: 'Kolkata warehouse',
		entries: [
			{
				journalVoucherId: 'jv_412',
				number: 'JV/26-27/000412',
				date: '2026-12-06',
				year: '2026-27',
				narration: 'Paid under protest against the FY 2023-24 assessment order (GC/26-27/0001)',
				lines: [],
			},
		],
		history: [],
		...over,
	}) as GovCorrectionView;
const decision = (outcome: 'upheld' | 'won' | 'partly') =>
	({
		outcome,
		decidedOn: '2026-12-15',
		reference: '',
		upheld: zero,
		journalVoucherId: null,
		journalNumber: null,
		narration: '',
		lines: [],
		at: '',
		by: null,
	}) as unknown as NonNullable<GovCorrectionView['decision']>;

function setup(
	options: {
		current?: GovCorrectionView;
		permissions?: string[];
		banks?: number;
		fail?: string;
		saved?: unknown;
		noId?: boolean;
	} = {},
) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const start = vi.fn(async () => undefined);
	const close = vi.fn();
	const fail = () => throwError(() => ({ error: { error: { message: options.fail } } }));
	const gateway = {
		get: vi.fn(() => of(options.current ?? view())),
		pay: vi.fn(() => (options.fail ? fail() : of({ payments: [{ journalNumber: 'JV/26-27/000413' }] }))),
		decide: vi.fn(() => (options.fail ? fail() : of({}))),
	};
	const banks = Array.from({ length: options.banks ?? 2 }, (_, i) => ({
		id: `led_${i}`,
		name: `Bank ${i}`,
		groupId: 'g_bank',
		active: true,
	}));
	const chart = vi.fn(() =>
		of({ groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }], ledgers: banks }),
	);
	const modals = {
		open: vi.fn((what: unknown) =>
			typeof what === 'function'
				? {
						componentInstance: { start },
						result:
							options.saved === undefined
								? Promise.reject(new Error('dismissed'))
								: Promise.resolve(options.saved),
					}
				: { close },
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [GovCorrectionPage, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideRouter([]),
			provideTanStackQuery(new QueryClient()),
			{
				provide: ActivatedRoute,
				useValue: { paramMap: of(convertToParamMap(options.noId ? {} : { id: 'gc_1' })) },
			},
			{ provide: GovCorrectionsGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['accounts.post', 'accounts.lock']) },
			},
		],
	});
	TestBed.overrideComponent(GovCorrectionPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(GovCorrectionPage);
	const page = fixture.componentInstance;
	const loaded = async () => {
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.correction.data()).toBeTruthy());
	};
	return { fixture, page, gateway, chart, notifier, modals, start, close, loaded };
}

describe('one correction (g2)', () => {
	it('reads the picture’s sample: under appeal, the demand with what was paid under protest and what waits', async () => {
		const { page, loaded } = setup();
		expect([page.words(), page.payKinds(), page.canPay(), page.canDecide(), page.canEdit()]).toEqual([
			null,
			[],
			false,
			false,
			false,
		]);
		await loaded();
		const w = page.words();
		expect(w).toMatchObject({
			status: 'en.govc_status_under_appeal',
			foundBy: 'en.govc_found_line_income_tax',
			form: null,
			mode: 'appeal',
			columns: ['govc_demanded', 'govc_paid_under_protest', 'govc_left_waiting'],
			totals: { demand: 22_320_000, second: 4_464_000, third: 17_856_000 },
			disputedPaise: 17_856_000,
			protestPaise: 4_464_000,
			entriesYear: '2026-27',
		});
		expect(w?.belongsTo).toContain('govc_year_finalised');
		expect(w?.rows.map((r) => r.third)).toEqual([9_600_000, 3_456_000, 4_800_000]);
		expect(w?.order).toContain('govc_order_text');
		expect([page.payKinds(), page.canPay(), page.canDecide(), page.canEdit()]).toEqual([
			['protest', 'settle'],
			true,
			true,
			true,
		]);
	});

	it('reads a filed correction with its form and what is left, and a decided one with what the decision kept', async () => {
		const filed = setup({
			current: view({
				status: 'paid',
				form: 'drc03',
				tax: 'gst',
				foundBy: 'us',
				order: null,
				appeal: null,
				yearState: null,
				entries: [],
				figures: {
					...view().figures,
					protest: zero,
					disputed: zero,
					settled: { ...zero, taxPaise: 12_000_000 },
				},
			}),
		});
		await filed.loaded();
		expect(filed.page.words()).toMatchObject({
			status: 'en.govc_status_paid',
			foundBy: 'en.govc_found_line_us',
			order: null,
			form: 'en.govc_form_drc03',
			appeal: null,
			mode: 'plain',
			columns: ['govc_demanded', 'govc_paid', 'govc_left_to_pay'],
			totals: { second: 12_000_000, third: 10_320_000 },
			entriesYear: null,
		});
		expect(filed.page.payKinds()).toEqual(['settle']);
		const decided = setup({
			current: view({
				status: 'open',
				decision: { ...decision('partly'), upheld: { ...zero, taxPaise: 6_000_000 } },
				figures: { ...view().figures, payablePaise: 3_600_000 },
			}),
			permissions: [],
		});
		await decided.loaded();
		expect(decided.page.words()).toMatchObject({
			mode: 'decided',
			columns: ['govc_demanded', 'govc_paid_under_protest', 'govc_kept_by_decision'],
			totals: { third: 6_000_000 },
		});
		expect([
			decided.page.payKinds(),
			decided.page.canPay(),
			decided.page.canEdit(),
			decided.page.canDecide(),
		]).toEqual([['settle'], false, false, false]);
	});

	it('reads nothing without an id in the address', () => {
		const { page, gateway } = setup({ noId: true });
		expect([page.id(), page.words()]).toEqual(['', null]);
		expect(gateway.get).not.toHaveBeenCalled();
	});

	it('offers a refund after a decision that sends money back, and nothing once settled', async () => {
		const back = setup({
			current: view({
				status: 'open',
				decision: decision('won'),
				figures: { ...view().figures, refundDuePaise: 4_464_000 },
			}),
		});
		await back.loaded();
		expect(back.page.payKinds()).toEqual(['refund']);
		const done = setup({ current: view({ status: 'closed', decision: decision('upheld') }) });
		await done.loaded();
		expect([done.page.payKinds(), done.page.canPay()]).toEqual([[], false]);
	});
});

describe('the history beneath it', () => {
	const t = (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key);
	const entry = (action: string, metadata: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
		at: '2026-11-14T10:00:00.000Z',
		who: 'Meera',
		role: 'Accountant',
		action,
		diffs: [],
		metadata,
		...over,
	});

	it('takes a payment from the order and the decision on, and a decision from the appeal on', () => {
		const { page } = setup();
		const c = view();
		expect(page.demanded({ order: c.order, decision: decision('partly') })).toEqual([
			{ event: 'assessed', on: '2026-11-12' },
			{ event: 'decided', on: '2026-12-15' },
		]);
		expect(page.demanded({ order: null, decision: null })).toEqual([
			{ event: 'assessed', on: null },
			{ event: 'decided', on: null },
		]);
		expect([page.appealed(c), page.appealed({ appeal: null })]).toEqual([
			[{ event: 'appealed', on: '2026-12-05' }],
			[{ event: 'appealed', on: null }],
		]);
	});

	it('words each step: recorded, appeal filed, correction filed, closed, changed, paid, refund, decided', () => {
		const rows = historyRows(
			[
				entry('govCorrection.record', {
					form: 'assessment_order',
					orderDate: '2026-11-12',
					totalPaise: 22_320_000,
				}),
				entry(
					'govCorrection.record',
					{ form: 'drc03', orderDate: null, totalPaise: 100, on: '2026-11-20' },
					{ role: null },
				),
				entry('govCorrection.appeal', { on: '2026-12-05' }, { role: null, who: null }),
				entry('govCorrection.correction_filed', { on: '2026-12-01' }),
				entry('govCorrection.closed', { on: '2026-12-02' }),
				entry('govCorrection.edit', {}, { diffs: [{ field: 'whatWasWrong' }, { field: 'taxPaise' }] }),
				entry('govCorrection.payment', {
					kind: 'protest',
					on: '2026-12-06',
					journalNumber: 'JV/26-27/000412',
					challan: 'C1',
				}),
				entry('govCorrection.payment', {
					kind: 'refund',
					on: '2027-02-20',
					journalNumber: 'JV/26-27/000600',
					challan: 'R7',
				}),
				entry('govCorrection.decision', {
					outcome: 'upheld',
					on: '2027-02-10',
					payablePaise: 100,
					refundDuePaise: 0,
				}),
				entry('govCorrection.decision', {
					outcome: 'won',
					on: '2027-02-10',
					payablePaise: 0,
					refundDuePaise: 200,
				}),
				entry('govCorrection.decision', {
					outcome: 'partly',
					on: '2027-02-10',
					payablePaise: 0,
					refundDuePaise: 0,
				}),
				entry('someone.else'),
			],
			view(),
			t,
		);
		expect(rows.map((r) => r.icon)).toEqual([
			'ri-file-add-line',
			'ri-file-add-line',
			'ri-scales-3-line',
			'ri-send-plane-line',
			'ri-checkbox-circle-line',
			'ri-edit-line',
			'ri-bank-line',
			'ri-bank-line',
			'ri-auction-line',
			'ri-auction-line',
			'ri-auction-line',
			'ri-information-line',
		]);
		expect(rows[0]).toMatchObject({ title: 'govc_h_recorded', when: '14 Nov 2026', who: 'Accountant' });
		expect(rows[0]?.line).toContain(
			'"parts":"govc_part_word_taxPaise, govc_part_word_interestPaise govc_and govc_part_word_penaltyPaise"',
		);
		expect(rows[1]).toMatchObject({ who: 'Meera', when: '20 Nov 2026' });
		expect(rows[1]?.line).toContain('govc_h_recorded_us');
		expect(rows[2]).toMatchObject({ who: 'govc_h_the_app', line: 'govc_h_appeal_text' });
		expect(rows[3]?.title).toBe('govc_h_correction_filed');
		expect(rows[4]?.title).toBe('govc_h_closed');
		expect(rows[5]?.line).toBe('govc_h_edited_text:{"fields":"govc_field_whatWasWrong, govc_field_taxPaise"}');
		expect(rows[6]).toMatchObject({
			title: 'govc_h_paid_protest',
			line: 'govc_h_paid_text:{"number":"JV/26-27/000412","challan":"C1"}',
		});
		expect(rows[7]?.line).toContain('govc_h_refund_text');
		expect(rows[8]?.line).toBe('govc_outcome_upheld; govc_h_left_to_pay:{"amount":"₹1.00"}');
		expect(rows[9]?.line).toBe('govc_outcome_won; govc_h_to_come_back:{"amount":"₹2.00"}');
		expect(rows[10]?.line).toBe('govc_outcome_partly');
		expect(rows[11]).toMatchObject({ title: 'someone.else', line: '' });
		const single = historyRows(
			[entry('govCorrection.record', { form: 'drc03', totalPaise: 5 })],
			view({ demand: { ...zero, lateFeePaise: 5 } }),
			t,
		);
		expect(single[0]?.line).toContain('"parts":"govc_part_word_lateFeePaise"');
	});
});

describe('Add a payment', () => {
	it('fills each part with what is left for the kind chosen, and posts it from the bank chosen', async () => {
		const { page, loaded, chart, gateway, notifier, close } = setup();
		await loaded();
		await page.openPay({} as never);
		expect([page.payKind(), page.payParts().taxPaise, page.choosesBank(), page.bankName()]).toEqual([
			'protest',
			'96000',
			true,
			'Bank 0',
		]);
		await page.openPay({} as never);
		expect(chart).toHaveBeenCalledTimes(1);
		expect(page.canConfirmPay()).toBe(false);
		page.setPayPart('taxPaise', '24000');
		page.setPayPart('interestPaise', '8640');
		page.setPayPart('penaltyPaise', '12000');
		page.challan.set(' BSR 0510308 / 00412 ');
		page.bankId.set('led_1');
		expect(page.canConfirmPay()).toBe(false);
		page.paidOn.set('2026-12-08');
		expect([page.canConfirmPay(), page.bankName(), page.payTotal()]).toEqual([true, 'Bank 1', 4_464_000]);
		await page.pay(page.correction.data() as GovCorrectionView);
		expect(gateway.pay).toHaveBeenCalledWith('gc_1', {
			kind: 'protest',
			split: protest,
			refundInterestPaise: 0,
			challan: 'BSR 0510308 / 00412',
			paidOn: '2026-12-08',
			bankLedgerId: 'led_1',
			version: 1,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('en.govc_pay_done');
		expect(close).toHaveBeenCalled();
		page.setPayKind('settle');
		expect(page.payParts()).toEqual({
			taxPaise: '96000',
			interestPaise: '34560',
			lateFeePaise: '',
			penaltyPaise: '48000',
		});
	});

	it('takes one amount after the decision, a refund with its interest, from the books’ only bank', async () => {
		const { page, loaded, gateway } = setup({
			banks: 1,
			current: view({
				status: 'open',
				decision: decision('won'),
				figures: { ...view().figures, refundDuePaise: 4_464_000 },
			}),
		});
		await loaded();
		await page.openPay({} as never);
		expect([page.payKind(), page.payAmount(), page.payOneAmount(), page.choosesBank()]).toEqual([
			'refund',
			'44640',
			true,
			false,
		]);
		page.payAmount.set('');
		page.refundInterest.set('250');
		page.challan.set('Refund 77');
		page.paidOn.set('2027-02-12');
		expect(page.canConfirmPay()).toBe(true);
		page.refundInterest.set('');
		expect(page.canConfirmPay()).toBe(false);
		page.payAmount.set('44640');
		await page.pay(page.correction.data() as GovCorrectionView);
		expect(gateway.pay).toHaveBeenCalledWith(
			'gc_1',
			expect.objectContaining({ kind: 'refund', bankLedgerId: null, split: { ...zero, taxPaise: 4_464_000 } }),
		);
		const none = setup({
			banks: 0,
			current: view({
				status: 'open',
				decision: decision('upheld'),
				figures: { ...view().figures, payablePaise: 100 },
			}),
		});
		await none.loaded();
		await none.page.openPay({} as never);
		expect([none.page.payKind(), none.page.payAmount(), none.page.bankName()]).toEqual(['settle', '1', '']);
	});

	it('tells a refusal in its own words, or as it came', async () => {
		const known = setup({ fail: 'gc_over_demand' });
		await known.loaded();
		await known.page.pay(known.page.correction.data() as GovCorrectionView);
		expect(known.notifier.showError).toHaveBeenCalledWith('en.govc_problem_gc_over_demand');
		const other = setup({ fail: 'Server down' });
		await other.loaded();
		await other.page.decide(other.page.correction.data() as GovCorrectionView);
		expect(other.notifier.showError).toHaveBeenCalledWith('Server down');
	});
});

describe('Record the decision', () => {
	it('keeps the whole disputed amount when upheld, nothing when won, the parts given when partly', async () => {
		const { page, loaded, gateway, notifier } = setup();
		expect([page.kept(), page.decisionFigures()]).toEqual([zero, { keptPaise: 0, held: 0, payable: 0, back: 0 }]);
		await loaded();
		page.openDecision({} as never);
		expect([page.outcome(), page.keptParts().taxPaise, page.canConfirmDecision()]).toEqual([
			'upheld',
			'120000',
			false,
		]);
		page.decidedOn.set('2026-12-15');
		expect(page.canConfirmDecision()).toBe(true);
		expect(page.decisionFigures()).toEqual({
			keptPaise: 22_320_000,
			held: 4_464_000,
			payable: 17_856_000,
			back: 0,
		});
		page.outcome.set('won');
		expect(page.decisionFigures()).toMatchObject({ keptPaise: 0, payable: 0, back: 4_464_000 });
		page.outcome.set('partly');
		page.setKeptPart('taxPaise', '44640');
		page.setKeptPart('interestPaise', '');
		page.setKeptPart('penaltyPaise', '');
		expect(page.decisionFigures()).toMatchObject({ keptPaise: 4_464_000, payable: 0, back: 0 });
		page.decisionReference.set(' CIT(A) order 41 ');
		await page.decide(page.correction.data() as GovCorrectionView);
		expect(gateway.decide).toHaveBeenCalledWith('gc_1', {
			outcome: 'partly',
			decidedOn: '2026-12-15',
			reference: 'CIT(A) order 41',
			upheld: { ...zero, taxPaise: 4_464_000 },
			version: 1,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('en.govc_decided_done');
		page.decidedOn.set('');
		expect(page.canConfirmDecision()).toBe(false);
	});
});

describe('Edit', () => {
	it('opens the correction’s form, and reads it again once saved', async () => {
		const saved = setup({ saved: { id: 'gc_1' } });
		await saved.loaded();
		await saved.page.edit(saved.page.correction.data() as GovCorrectionView);
		expect(saved.start).toHaveBeenCalledWith(expect.objectContaining({ id: 'gc_1' }));
		await vi.waitFor(() => expect(saved.gateway.get).toHaveBeenCalledTimes(2));
		const dismissed = setup();
		await dismissed.loaded();
		await dismissed.page.edit(dismissed.page.correction.data() as GovCorrectionView);
		expect(dismissed.gateway.get).toHaveBeenCalledTimes(1);
	});
});
