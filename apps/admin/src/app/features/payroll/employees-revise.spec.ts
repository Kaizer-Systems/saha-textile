import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PayrollGateway } from '@core/accounts/payroll.gateway';
import { dayLimits } from '@core/date-rules/day-limits.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { pickRow } from '@shared/ui/time-box/time-box.testing';

import { EmployeesPage, employeeWrite } from './employees-page';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';
import { RevisePayPopup } from './revise-pay-popup';

import type { EmployeeView } from '@saha-textile/contracts';

/** Employees (brief 26 SR2, SR4): Revise pay beside Edit, and the skill level a State's minimum wages are set by. */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const person = (over: Record<string, unknown> = {}) =>
	({
		id: 'e1',
		name: 'Asha Das',
		code: 'E-001',
		designation: '',
		department: '',
		userId: null,
		locationId: 'l1',
		joinedOn: '2025-06-01',
		leftOn: null,
		pan: 'ABCDE1234F',
		aadhaar: 'XXXX XXXX 1234',
		uan: '',
		esiNumber: '',
		ptState: '19',
		taxRegime: 'new',
		dateOfBirth: '1990-05-01',
		taxDeclarations: [],
		bankAccount: '',
		ifsc: '',
		pfOn: true,
		esiOn: false,
		structure: { basic: 16_000, da: 0, hra: 0, special: 0, conveyance: 0, other: 0 },
		advanceDueINR: 0,
		advancePerMonthINR: 0,
		masked: true,
		createdAt: '2026-04-01T00:00:00.000Z',
		updatedAt: '2026-04-01T00:00:00.000Z',
		version: 3,
		...over,
	}) as unknown as EmployeeView;

async function employees(
	permissions = ['payroll.index', 'payroll.edit'],
	route?: unknown,
	bare = false,
	extra: { staff?: EmployeeView[]; gateway?: Record<string, unknown>; locations?: unknown[] } = {},
) {
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const gateway = {
		employees: vi.fn(() => of(extra.staff ?? [person()])),
		rules: vi.fn(() => of([])),
		...extra.gateway,
	};
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.rev-test-modal').forEach((node) => node.remove());
	const views: { detectChanges: () => void }[] = [];
	const popups: { content: unknown; options: unknown; start: ReturnType<typeof vi.fn> }[] = [];
	TestBed.configureTestingModule({
		imports: [
			EmployeesPage,
			TranslocoTestingModule.forRoot({
				langs: { en: PAYROLL_REFUSALS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			dayLimits('2026-12-01').provider,
			...(route === undefined ? [] : [{ provide: ActivatedRoute, useValue: route }]),
			{
				provide: PayrollGateway,
				useValue: gateway,
			},
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of(extra.locations ?? [{ id: 'l1', name: 'Barasat', active: true }])) },
			},
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: unknown, options: unknown) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						if (!(content instanceof TemplateRef)) {
							const start = vi.fn();
							popups.push({ content, options, start });
							return { ...ref, componentInstance: { start } };
						}
						const view = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(view);
						view.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'rev-test-modal';
						holder.append(...(view.rootNodes as Node[]));
						document.body.append(holder);
						views.push(view);
						return ref;
					}),
				},
			},
		],
	});
	if (bare) TestBed.overrideComponent(EmployeesPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(EmployeesPage);
	fixture.detectChanges();
	await settle(fixture);
	const redraw = async () => {
		views.at(-1)?.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		views.at(-1)?.detectChanges();
	};
	return { fixture, page: fixture.componentInstance, redraw, popups, gateway, notifier };
}

const modal = <T extends HTMLElement = HTMLSelectElement>(selector: string) =>
	[...document.querySelectorAll('.rev-test-modal')].at(-1)?.querySelector(selector) as T | null;

describe('Revise pay and the skill level on Employees (SR2, SR4)', () => {
	it('opens Revise pay, large, for the person on the row beside Edit, named on hover', async () => {
		const { fixture, popups } = await employees();
		const revise = fixture.nativeElement.querySelector('#emp_revise_e1') as HTMLButtonElement;
		expect(revise.title).toBe('payroll_revise_pay');
		revise.click();
		expect(popups).toHaveLength(1);
		expect(popups[0]?.content).toBe(RevisePayPopup);
		expect(popups[0]?.options).toEqual({ centered: true, size: 'xl' });
		expect(popups[0]?.start).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1', name: 'Asha Das' }));
	});

	it('locks the pay of someone whose change a month was approved on, and leads to Revise pay from there', async () => {
		const gateway = { structures: vi.fn(() => of([{ id: 'tpl_shop', name: 'Shop staff' }])) };
		const { page, popups, redraw, fixture } = await employees(undefined, undefined, false, {
			staff: [person({ payByRevision: true }), person({ id: 'e2', name: 'Bina' })],
			gateway,
		});
		const edit = async (id: string) => {
			const row = (fixture.nativeElement.querySelector(`#emp_revise_${id}`) as HTMLElement).closest('tr');
			(row?.querySelector('button[title="edit"]') as HTMLButtonElement).click();
			await redraw();
			const boxes = page.heads.map((h) => (modal<HTMLInputElement>(`#emp_s_${h}`) as HTMLInputElement).disabled);
			return [boxes, !!modal('#emp_template'), !!modal('#emp_pay_revise')];
		};
		expect(await edit('e2')).toEqual([Array(6).fill(false), true, false]);
		expect(await edit('e1')).toEqual([Array(6).fill(true), false, true]);
		modal<HTMLButtonElement>('#emp_pay_revise')?.click();
		expect(popups.map((popup) => popup.content)).toEqual([RevisePayPopup]);
		expect(popups[0]?.start).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1' }));
	});

	it('offers no Revise pay to someone who may not edit', async () => {
		const { fixture } = await employees(['payroll.index']);
		expect(fixture.nativeElement.querySelector('#emp_revise_e1')).toBeNull();
	});

	it('picks the skill level, or none, on the employee form', async () => {
		const { fixture, page, redraw } = await employees();
		(fixture.nativeElement.querySelector('#emp_add') as HTMLButtonElement).click();
		await redraw();
		const skill = modal('#emp_skill') as HTMLSelectElement;
		expect([...skill.options].map((o) => [o.value, o.textContent?.trim()])).toEqual([
			['', '—'],
			['unskilled', 'payroll_skill_unskilled'],
			['semi_skilled', 'payroll_skill_semi_skilled'],
			['skilled', 'payroll_skill_skilled'],
			['highly_skilled', 'payroll_skill_highly_skilled'],
		]);
		expect(skill.value).toBe('');
		skill.value = 'skilled';
		skill.dispatchEvent(new Event('change'));
		await redraw();
		expect(page.form().skillLevel).toBe('skilled');
		skill.value = '';
		skill.dispatchEvent(new Event('change'));
		expect(page.form().skillLevel).toBeNull();
	});

	it('keeps a person’s structure template, CTC and skill level on an edit, and leaves them out when unset', () => {
		expect(
			employeeWrite(person({ templateId: 'tpl_shop', ctcYearINR: 300_000, skillLevel: 'semi_skilled' })),
		).toMatchObject({ templateId: 'tpl_shop', ctcYearINR: 300_000, skillLevel: 'semi_skilled' });
		const plain = employeeWrite(person({ templateId: null, ctcYearINR: null, skillLevel: null }));
		expect(['templateId' in plain, 'ctcYearINR' in plain, 'skillLevel' in plain]).toEqual([false, false, false]);
	});

	it('lands from the worklist on the person asked for, their form opened once the staff are read', async () => {
		const { page, fixture } = await employees(undefined, {
			snapshot: { queryParamMap: convertToParamMap({ employeeId: 'e1' }) },
		});
		expect(page.editing()?.id).toBe('e1');
		expect(document.querySelectorAll('.rev-test-modal')).toHaveLength(1);
		fixture.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(document.querySelectorAll('.rev-test-modal')).toHaveLength(1);
	});

	it('opens no form for someone not on the staff, nothing asked, or no form to open', async () => {
		for (const route of [
			{ snapshot: { queryParamMap: convertToParamMap({ employeeId: 'e9' }) } },
			{ snapshot: { queryParamMap: convertToParamMap({}) } },
			{ snapshot: {} },
			{},
		]) {
			const { page } = await employees(undefined, route);
			expect([page.editing(), document.querySelectorAll('.rev-test-modal').length]).toEqual([null, 0]);
		}
		const bare = await employees(
			undefined,
			{ snapshot: { queryParamMap: convertToParamMap({ employeeId: 'e1' }) } },
			true,
		);
		expect(bare.page.editing()).toBeNull();
	});

	describe('the revision letter (SR2)', () => {
		const version = (from: string) => ({ from, structure: {}, ctcYearINR: null, reason: '', decrease: false });
		const revised = person({ salaryHistory: [version('2026-04-01'), version('2026-12-01')] });
		const first = person({ id: 'e2', name: 'Rafiq Ali', salaryHistory: [version('2026-04-01')] });
		const downloads: string[] = [];
		afterEach(() => vi.restoreAllMocks());
		const watchDownloads = () => {
			downloads.length = 0;
			URL.createObjectURL = vi.fn(() => 'blob:letter');
			URL.revokeObjectURL = vi.fn();
			vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
				downloads.push(this.download);
			});
		};

		it('offers the letter of a person’s latest revision only, never of a first salary', async () => {
			const { fixture, page } = await employees(undefined, undefined, false, { staff: [revised, first] });
			expect([page.lastRevision(revised), page.lastRevision(first), page.lastRevision(person())]).toEqual([
				'2026-12-01',
				null,
				null,
			]);
			const letter = fixture.nativeElement.querySelector('#emp_letter_e1') as HTMLButtonElement;
			expect(letter.title).toBe('payroll_revision_letter');
			expect(fixture.nativeElement.querySelector('#emp_letter_e2')).toBeNull();
		});

		it('offers no letter to someone who may not read the books', async () => {
			const { fixture } = await employees(['payroll.edit'], undefined, false, { staff: [revised] });
			expect(fixture.nativeElement.querySelector('#emp_letter_e1')).toBeNull();
		});

		it('lists a person’s revision letters newest first, each as kept when issued, and downloads one', async () => {
			watchDownloads();
			const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
			// Extra-day arrears brief (XA-D4): a rise asked how to pay its arrears shows the choice, by whom and when.
			const asked = (from: string, arrearsOn: string, name?: string) => ({
				...version(from),
				arrearsOn,
				acceptedAt: '2026-12-03T06:00:00.000Z',
				...(name ? { acceptedByName: name } : {}),
			});
			const three = person({
				salaryHistory: [
					version('2026-04-01'),
					asked('2026-09-01', 'heads'),
					asked('2026-12-01', 'heads_and_extra_days', 'Moulik Patra'),
				],
			});
			const kept = [{ ref: '2026-12-01', issuedAt: '2026-12-01', issuedBy: 'adm_1', formatName: 'Letter A' }];
			const { fixture, page, gateway, notifier, redraw } = await employees(undefined, undefined, false, {
				staff: [three],
				gateway: { revisionLetterPdf: vi.fn(() => of(pdf)), revisionLetters: vi.fn(() => of(kept)) },
			});
			expect(page.letterRows()).toEqual([]);
			// No letters are read until a person's are opened.
			expect(gateway['revisionLetters']).not.toHaveBeenCalled();
			(fixture.nativeElement.querySelector('#emp_letter_e1') as HTMLButtonElement).click();
			await redraw();
			await new Promise((resolve) => setTimeout(resolve, 0));
			await redraw();
			expect(gateway['revisionLetters']).toHaveBeenCalledWith('e1');
			const day = page.day('2026-12-03');
			expect(page.letterRows()).toEqual([
				{
					from: '2026-12-01',
					issued: kept[0],
					arrears: { on: 'heads_and_extra_days', who: 'Moulik Patra', day },
				},
				{ from: '2026-09-01', issued: null, arrears: { on: 'heads', who: '', day } },
			]);
			expect(modal('#emp_letter_arrears_2026-12-01')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
				`emp_letter_arrears_heads_and_extra_days · Moulik Patra, ${day}`,
			);
			expect(modal('#emp_letter_arrears_2026-09-01')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
				`emp_letter_arrears_heads · ${day}`,
			);
			expect(modal('.modal-title')?.textContent?.trim()).toBe('emp_letters_title');
			const rows = [...(modal('tbody')?.querySelectorAll('tr') ?? [])].map((tr) =>
				[...tr.querySelectorAll('td')].slice(0, 3).map((td) => td.firstChild?.textContent?.trim()),
			);
			expect(rows).toEqual([
				['emp_letter_from', page.day('2026-12-01'), 'Letter A'],
				['emp_letter_from', 'emp_letter_not_kept', 'emp_letter_current'],
			]);
			(modal('#emp_letter_download_2026-09-01') as HTMLButtonElement).click();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(gateway['revisionLetterPdf']).toHaveBeenCalledWith('e1', '2026-09-01');
			expect(downloads).toEqual(['revision-letter-2026-09-01.pdf']);
			expect(URL.createObjectURL).toHaveBeenCalledWith(pdf);
			(gateway['revisionLetterPdf'] as ReturnType<typeof vi.fn>).mockReturnValueOnce(
				throwError(() => ({ error: { message: 'revision_letter_not_found' } })),
			);
			await page.letter(three, '2026-12-01');
			expect(notifier.showError).toHaveBeenCalledWith('There is no revision saved from that day.');
			expect(downloads).toHaveLength(1);
		});

		it('lists no letters for a first salary alone, or no history, and reads none for no one', async () => {
			const { page, gateway } = await employees(undefined, undefined, false, {
				gateway: { revisionLetters: vi.fn(() => of([])) },
			});
			page.lettersOf.set(first);
			expect(page.letterRows()).toEqual([]);
			page.lettersOf.set(person());
			expect(page.letterRows()).toEqual([]);
			// A rise nobody was asked about shows no arrears line.
			page.lettersOf.set(person({ salaryHistory: [version('2026-04-01'), version('2026-09-01')] }));
			expect(page.letterRows()).toEqual([{ from: '2026-09-01', issued: null, arrears: null }]);
			page.lettersOf.set(null);
			await page.issued.refetch();
			expect(gateway['revisionLetters']).toHaveBeenLastCalledWith('');
		});
	});

	describe('Form 16 Part B (revision 6, C6)', () => {
		const downloads: string[] = [];
		afterEach(() => vi.restoreAllMocks());
		const watchDownloads = () => {
			downloads.length = 0;
			URL.createObjectURL = vi.fn(() => 'blob:form16');
			URL.revokeObjectURL = vi.fn();
			vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
				downloads.push(this.download);
			});
		};

		it('lists the person’s ready years, downloads one, and says when it can’t', async () => {
			watchDownloads();
			const pdf = new Blob(['%PDF'], { type: 'application/pdf' });
			const years = [{ year: '2026-27', regime: 'old', lastMonth: '2027-03' }];
			const { fixture, page, gateway, notifier, redraw } = await employees(undefined, undefined, false, {
				staff: [person()],
				gateway: { form16Years: vi.fn(() => of(years)), form16Pdf: vi.fn(() => of(pdf)) },
			});
			expect(gateway['form16Years']).not.toHaveBeenCalled();
			const button = fixture.nativeElement.querySelector('#emp_form16_e1') as HTMLButtonElement;
			expect(button.title).toBe('payroll_form16');
			button.click();
			await redraw();
			await new Promise((resolve) => setTimeout(resolve, 0));
			await redraw();
			expect(gateway['form16Years']).toHaveBeenCalledWith('e1');
			expect(modal('.modal-title')?.textContent?.trim()).toBe('emp_form16_title');
			expect(modal('tbody')?.textContent).toContain('payroll_regime_old');
			(modal('#emp_form16_download_2026-27') as HTMLButtonElement).click();
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(gateway['form16Pdf']).toHaveBeenCalledWith('e1', '2026-27');
			expect(downloads).toEqual(['form16-part-b-2026-27.pdf']);
			(gateway['form16Pdf'] as ReturnType<typeof vi.fn>).mockReturnValueOnce(
				throwError(() => ({ error: { message: 'form16_not_ready' } })),
			);
			await page.form16(person(), '2025-26');
			expect(notifier.showError).toHaveBeenCalledWith(
				"That year's Form 16 Part B isn't ready: its last month isn't posted yet.",
			);
		});

		it('says no year is ready yet, and reads none for no one', async () => {
			const { fixture, page, gateway, redraw } = await employees(undefined, undefined, false, {
				staff: [person()],
				gateway: { form16Years: vi.fn(() => of([])) },
			});
			(fixture.nativeElement.querySelector('#emp_form16_e1') as HTMLButtonElement).click();
			await redraw();
			await new Promise((resolve) => setTimeout(resolve, 0));
			await redraw();
			expect(modal('tbody')?.textContent).toContain('emp_form16_none');
			page.form16Of.set(null);
			await page.form16Years.refetch();
			expect(gateway['form16Years']).toHaveBeenLastCalledWith('');
		});
	});

	describe('a person’s own shift and penalty rules (PN2)', () => {
		const STORE_SHIFT = {
			locationId: 'l1',
			start: '09:30',
			end: '18:30',
			fullDayHours: 8,
			graceMinutes: 10,
			weeklyOff: [2],
		};
		const SETS = [
			{ key: 'P1', name: 'Shop floor', isDefault: true, rules: [] },
			{ key: 'P2', name: 'Office', isDefault: false, rules: [] },
		];
		const rules = (sets = SETS) =>
			vi.fn(() =>
				of([
					{
						id: 'v1',
						from: '2026-04-01',
						shifts: [STORE_SHIFT],
						states: [{ stateCode: '19', penaltySets: sets }],
					},
				]),
			);
		const opened = async (sets = SETS) => {
			const harness = await employees(undefined, undefined, false, {
				gateway: { rules: rules(sets) },
				locations: [
					{ id: 'l1', name: 'Barasat', active: true, stateCode: '19' },
					{ id: 'l2', name: 'Warehouse', active: true },
				],
			});
			(harness.fixture.nativeElement.querySelector('#emp_add') as HTMLButtonElement).click();
			await harness.redraw();
			return harness;
		};

		it('works to the store’s shift, or the default one, and offers the State’s rule sets with its default', async () => {
			const { page } = await opened();
			expect(page.storeShift()).toEqual(STORE_SHIFT);
			expect([page.penaltySets().map((x) => x.key), page.defaultPenaltySet()?.key]).toEqual([['P1', 'P2'], 'P1']);
			const kind = modal('#emp_shift_kind') as HTMLSelectElement;
			expect([...kind.options].map((o) => [o.value, o.textContent?.trim()])).toEqual([
				['store', 'emp_shift_store'],
				['own', 'emp_shift_own'],
			]);
			const sets = modal('#emp_penalty_set') as HTMLSelectElement;
			expect([...sets.options].map((o) => o.value)).toEqual(['', '__none', 'P1', 'P2']);
			page.patch({ locationId: 'l2' });
			expect([page.storeShift().start, page.penaltySets(), page.defaultPenaltySet()]).toEqual([
				'10:00',
				[],
				null,
			]);
			const none = await employees();
			expect(none.page.storeShift()).toEqual({
				start: '10:00',
				end: '19:00',
				fullDayHours: 8,
				graceMinutes: 0,
				weeklyOff: [0],
			});
		});

		it('names no default set when the State’s default has no name', async () => {
			const { page } = await opened([{ key: 'P1', name: '', isDefault: true, rules: [] }]);
			expect(page.defaultPenaltySet()?.name).toBe('');
			expect(modal('#emp_penalty_set')?.querySelector('option')?.textContent?.trim()).toBe('emp_penalty_default');
		});

		it('gives a person their own times from the store’s, kept within a day and the grace allowed, or the store’s again', async () => {
			const { page, redraw } = await opened();
			const kind = modal('#emp_shift_kind') as HTMLSelectElement;
			kind.value = 'own';
			kind.dispatchEvent(new Event('change'));
			await redraw();
			expect(page.form().shift).toEqual({
				start: '09:30',
				end: '18:30',
				fullDayHours: 8,
				graceMinutes: 10,
				weeklyOff: [2],
			});
			const enter = async (id: string, value: string) => {
				const box = modal(`#${id}`) as HTMLInputElement;
				box.value = value;
				box.dispatchEvent(new Event('input'));
				await redraw();
			};
			pickRow(modal('#emp_shift_start'), '09:00');
			pickRow(modal('#emp_shift_end'), '18:00');
			await enter('emp_shift_hours', '30');
			await enter('emp_shift_grace', '300');
			expect(page.form().shift).toMatchObject({
				start: '09:00',
				end: '18:00',
				fullDayHours: 24,
				graceMinutes: 240,
			});
			page.patchShift({ start: '', fullDayHours: 0, graceMinutes: -5 });
			expect(page.form().shift).toMatchObject({ start: '09:00', fullDayHours: 0.5, graceMinutes: 0 });
			page.patchShift({ fullDayHours: 'long', graceMinutes: 'some' });
			expect(page.form().shift).toMatchObject({ fullDayHours: 0.5, graceMinutes: 0 });
			(modal('#emp_shift_off_6') as HTMLButtonElement).click();
			await redraw();
			expect(page.form().shift?.weeklyOff).toEqual([2, 6]);
			expect(modal('#emp_shift_off_6')?.classList.contains('btn-theme')).toBe(true);
			(modal('#emp_shift_off_2') as HTMLButtonElement).click();
			expect(page.form().shift?.weeklyOff).toEqual([6]);
			page.patch({ shift: { start: '09:00', end: '18:00', fullDayHours: 8, graceMinutes: 0 } });
			await redraw();
			expect(modal('#emp_shift_off_1')?.classList.contains('btn-outline')).toBe(true);
			page.toggleShiftOff(1);
			expect(page.form().shift?.weeklyOff).toEqual([1]);
			kind.value = 'store';
			kind.dispatchEvent(new Event('change'));
			await redraw();
			expect([page.form().shift, modal('#emp_shift_start')]).toEqual([null, null]);
			page.patchShift({ start: '08:00' });
			page.toggleShiftOff(3);
			expect(page.form().shift).toBeNull();
		});

		it('picks the State’s default rule set, none, or a set of its own', async () => {
			const { page, redraw } = await opened();
			expect(page.penaltyChoice()).toBe('');
			const pick = async (value: string) => {
				const box = modal('#emp_penalty_set') as HTMLSelectElement;
				box.value = value;
				box.dispatchEvent(new Event('change'));
				await redraw();
			};
			await pick('__none');
			expect([page.form().penaltySet, page.penaltyChoice()]).toEqual([null, '__none']);
			await pick('P2');
			expect([page.form().penaltySet, page.penaltyChoice()]).toEqual(['P2', 'P2']);
			await pick('');
			expect([page.form().penaltySet, page.penaltyChoice()]).toEqual(['', '']);
		});

		it('keeps a person’s own shift and rule set on an edit, and leaves them out when unset', () => {
			const shift = { start: '09:00', end: '18:00', fullDayHours: 8, graceMinutes: 5, weeklyOff: [0] };
			const written = employeeWrite(person({ shift, penaltySet: 'P2' }));
			expect([written.shift, written.penaltySet]).toEqual([shift, 'P2']);
			expect(written.shift?.weeklyOff).not.toBe(shift.weeklyOff);
			expect(employeeWrite(person({ shift: null, penaltySet: null })).penaltySet).toBeNull();
			const plain = employeeWrite(person());
			expect(['shift' in plain, 'penaltySet' in plain]).toEqual([false, false]);
		});

		it('works to the location’s named shifts: its first as the store’s, another by its code, or the person’s own', async () => {
			const SHIFTS = [
				{ key: 'S1', name: 'Morning', start: '09:00', end: '17:00', fullDayHours: 8, graceMinutes: 10 },
				{ key: 'S2', name: 'Evening', start: '14:00', end: '22:00', fullDayHours: 8, graceMinutes: 10 },
			];
			const harness = await employees(undefined, undefined, false, {
				gateway: { rules: rules() },
				locations: [
					{ id: 'l1', name: 'Barasat', active: true, stateCode: '19', shifts: SHIFTS },
					{ id: 'l2', name: 'Warehouse', active: true },
				],
			});
			(harness.fixture.nativeElement.querySelector('#emp_add') as HTMLButtonElement).click();
			await harness.redraw();
			const { page, redraw } = harness;
			expect([page.locationShifts(), page.storeShift()]).toEqual([SHIFTS, { ...SHIFTS[0], weeklyOff: [0] }]);
			const kind = modal('#emp_shift_kind') as HTMLSelectElement;
			expect([...kind.options].map((o) => [o.value, o.textContent?.trim()])).toEqual([
				['store', 'emp_shift_store'],
				['S2', 'Evening (14:00–22:00)'],
				['own', 'emp_shift_own'],
			]);
			expect(page.shiftChoice()).toBe('store');
			kind.value = 'S2';
			kind.dispatchEvent(new Event('change'));
			await redraw();
			expect([page.form().shiftKey, page.form().shift, page.shiftChoice()]).toEqual(['S2', null, 'S2']);
			page.setShiftChoice('own');
			expect([page.shiftChoice(), page.form().shift?.start]).toEqual(['own', '09:00']);
			page.setShiftChoice('store');
			expect([page.form().shiftKey, page.form().shift, page.shiftChoice()]).toEqual([null, null, 'store']);
			page.patch({ locationId: 'l2' });
			expect(page.locationShifts()).toEqual([]);
			expect(employeeWrite(person({ shiftKey: 'S2' })).shiftKey).toBe('S2');
			expect('shiftKey' in employeeWrite(person({ shiftKey: null }))).toBe(false);
		});
	});

	describe('the login note (B8)', () => {
		it('says, on a person’s form, when they have no login yet for My attendance', async () => {
			const landing = (employeeId: string) => ({
				snapshot: { queryParamMap: convertToParamMap({ employeeId }) },
			});
			await employees(undefined, landing('e1'));
			expect(modal('#emp_no_login')?.textContent?.trim()).toBe('payroll_emp_no_login');
			await employees(undefined, landing('e2'), false, {
				staff: [person({ id: 'e2', userId: 'adm_7' })],
			});
			expect([document.querySelectorAll('.rev-test-modal').length, modal('#emp_no_login')]).toEqual([1, null]);
		});

		it('says it on a new person’s form too, until a login is picked there', async () => {
			const { fixture, page, redraw } = await employees();
			(fixture.nativeElement.querySelector('#emp_add') as HTMLButtonElement).click();
			await redraw();
			expect(modal('#emp_no_login')?.textContent?.trim()).toBe('payroll_emp_no_login');
			page.patch({ userId: 'adm_7' });
			await redraw();
			expect([document.querySelectorAll('.rev-test-modal').length, modal('#emp_no_login')]).toEqual([1, null]);
		});
	});

	describe('the biometric machine ID (B1)', () => {
		it('shows a person’s machine ID on their form, takes a new one, and saves it with the rest', async () => {
			const updateEmployee = vi.fn((_id: string, _write: unknown) => of(person()));
			const { redraw } = await employees(
				undefined,
				{ snapshot: { queryParamMap: convertToParamMap({ employeeId: 'e1' }) } },
				false,
				{ staff: [person({ machineId: '0042' })], gateway: { updateEmployee } },
			);
			const machine = modal<HTMLInputElement>('#emp_machine') as HTMLInputElement;
			expect([machine.value, machine.maxLength]).toEqual(['0042', 20]);
			machine.value = '0077';
			machine.dispatchEvent(new Event('input'));
			await redraw();
			modal<HTMLButtonElement>('#emp_save')?.click();
			await vi.waitFor(() => expect(updateEmployee).toHaveBeenCalled());
			expect(updateEmployee.mock.calls[0]?.[1]).toMatchObject({ machineId: '0077', version: 3 });
		});

		it('reads a person without one as no machine ID', async () => {
			expect(employeeWrite(person()).machineId).toBe('');
			await employees(undefined, { snapshot: { queryParamMap: convertToParamMap({ employeeId: 'e1' }) } });
			expect(modal<HTMLInputElement>('#emp_machine')?.value).toBe('');
		});
	});
});
