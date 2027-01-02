import { ApplicationRef, TemplateRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AttendanceGateway } from '@core/accounts/attendance.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { choose, isList, optionsOf } from '@shared/ui/select/select.testing';

import { AttendancePenalties, penaltyLines, type PenaltyLine } from './attendance-penalties';
import { PAYROLL_REFUSALS } from './payroll-refusals.testing';

import type { PenaltyMonthView } from '@saha-textile/contracts';

/**
 * Payroll › Attendance › Penalties (brief 26 PN3): each person's penalties for the month as the rules gave them, and
 * their corrections, made at once by someone who may change days or asked for by anyone else.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const WORDS = {
	pnc_takes: '{{ days }} of {{ leave }}',
	pn_gives_warning: 'a warning',
	pnc_without_pay: 'without pay',
	pnc_cancelled: 'cancelled',
	pnc_changed_to: 'changed to {{ days }}',
	pnc_added: 'added',
	pnc_status_applied: 'applied',
	pnc_status_waiting: 'waiting',
	pnc_status_turned_down: 'turned down',
};
type Person = PenaltyMonthView['people'][number];
const fired = (id: string, action: unknown, over: Record<string, unknown> = {}) => ({
	id,
	ruleName: 'Late three days running',
	on: '2026-11-06',
	days: ['2026-11-04', '2026-11-05', '2026-11-06'],
	action,
	...over,
});
const correction = (id: string, change: unknown, status: string) => ({
	id,
	change,
	askedBy: 'adm_1',
	askedAt: '2026-11-07T06:00:00.000Z',
	status,
	decidedBy: null,
	decidedAt: null,
});
const taken = { leaveByType: {}, withoutPay: 0 };
const ASHA = {
	employeeId: 'e1',
	name: 'Asha Das',
	setName: 'Shop floor',
	fired: [
		fired('f1', { kind: 'leave', leaveKey: 'CL', days: 1, thenWithoutPay: true }),
		fired('f2', { kind: 'warning' }, { on: '2026-11-03', days: ['2026-11-02', '2026-11-03'] }),
		fired('f3', { kind: 'without_pay', days: 0.5 }),
		fired('f4', { kind: 'leave', leaveKey: 'XX', days: 0.5, thenWithoutPay: true }),
	],
	corrections: [
		correction('c1', { kind: 'reduce', penaltyId: 'f1', days: 0.5, reason: 'Bus strike' }, 'turned_down'),
		correction('c2', { kind: 'cancel', penaltyId: 'f1', reason: 'Doctor’s note' }, 'applied'),
		correction('c3', { kind: 'reduce', penaltyId: 'f3', days: 0, reason: 'Traffic' }, 'waiting'),
		correction('c4', { kind: 'add', leaveKey: null, days: 1, reason: 'Walked out' }, 'applied'),
	],
	taken,
} as unknown as Person;
const RAFIQ = {
	employeeId: 'e2',
	name: 'Rafiq Ali',
	setName: null,
	fired: [],
	corrections: [correction('c5', { kind: 'add', leaveKey: 'CL', days: 0.5, reason: 'Left early' }, 'waiting')],
	taken,
} as unknown as Person;
const MITALI = {
	employeeId: 'e3',
	name: 'Mitali Sen',
	setName: 'Shop floor',
	fired: [],
	corrections: [],
	taken,
} as Person;
const IMRAN = { employeeId: 'e4', name: 'Imran Khan', setName: null, fired: [], corrections: [], taken } as Person;
const view = (over: Partial<PenaltyMonthView> = {}): PenaltyMonthView => ({
	month: '2026-11',
	locationId: 'loc_b',
	lockedAt: null,
	addUntil: '2026-11',
	leaveTypes: [
		{ key: 'CL', name: 'Casual leave' },
		{ key: 'EL', name: 'Earned leave' },
	],
	people: [ASHA, RAFIQ, MITALI, IMRAN],
	...over,
});

interface Options {
	view?: PenaltyMonthView;
	permissions?: string[];
	month?: string;
	gateway?: Record<string, unknown>;
}

async function penalties(options: Options = {}) {
	TestBed.resetTestingModule();
	document.body.querySelectorAll('.pnc-test-modal').forEach((node) => node.remove());
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const refs: { close: ReturnType<typeof vi.fn>; dismiss: ReturnType<typeof vi.fn> }[] = [];
	const views: { detectChanges: () => void }[] = [];
	const gateway = {
		penalties: vi.fn(() => of(options.view ?? view())),
		correctPenalty: vi.fn(() => of({})),
		...options.gateway,
	};
	TestBed.configureTestingModule({
		imports: [
			AttendancePenalties,
			TranslocoTestingModule.forRoot({
				langs: { en: { ...PAYROLL_REFUSALS, ...WORDS } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AttendanceGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(options.permissions ?? ['attendance.index', 'attendance.edit']) },
			},
			{
				provide: NgbModal,
				useValue: {
					open: vi.fn((content: unknown) => {
						const ref = { close: vi.fn(), dismiss: vi.fn() };
						refs.push(ref);
						if (!(content instanceof TemplateRef)) return ref;
						const drawn = content.createEmbeddedView({ $implicit: ref });
						TestBed.inject(ApplicationRef).attachView(drawn);
						drawn.detectChanges();
						const holder = document.createElement('div');
						holder.className = 'pnc-test-modal';
						holder.append(...(drawn.rootNodes as Node[]));
						document.body.append(holder);
						views.push(drawn);
						return ref;
					}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(AttendancePenalties);
	fixture.componentRef.setInput('month', options.month ?? '2026-11');
	fixture.componentRef.setInput('locationId', 'loc_b');
	fixture.detectChanges();
	await settle(fixture);
	const redraw = async () => {
		views.at(-1)?.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		views.at(-1)?.detectChanges();
	};
	const find = <T extends HTMLElement = HTMLButtonElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	return { fixture, page: fixture.componentInstance, gateway, notifier, refs, redraw, find };
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, ' ').trim();
const inModal = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
	[...document.querySelectorAll('.pnc-test-modal')].at(-1)?.querySelector(selector) as T | null;
const enter = async (redraw: () => Promise<void>, box: Element | null | undefined, value: string) => {
	if (isList(box)) choose(box, value);
	else {
		(box as HTMLInputElement).value = value;
		box?.dispatchEvent(new Event('input'));
	}
	await redraw();
};
const lineOf = (lines: PenaltyLine[], firedId: string) => lines.find((l) => l.fired?.id === firedId) as PenaltyLine;

describe('the lines of the Penalties tab (PN3)', () => {
	it('gives each penalty the rules gave with its latest live correction, then the ones added, or one empty line', () => {
		const lines = penaltyLines(view());
		expect(
			lines.map((l) => [l.person.employeeId, l.fired?.id ?? null, l.added?.id ?? null, l.correction?.id ?? null]),
		).toEqual([
			['e1', 'f1', null, 'c2'],
			['e1', 'f2', null, null],
			['e1', 'f3', null, 'c3'],
			['e1', 'f4', null, null],
			['e1', null, 'c4', null],
			['e2', null, 'c5', null],
			['e3', null, null, null],
			['e4', null, null, null],
		]);
		expect(penaltyLines(undefined)).toEqual([]);
	});
});

describe('Payroll › Attendance › Penalties (PN3)', () => {
	it('shows each line: the rule, the days it counted, what it takes, and its correction', async () => {
		const { page, find } = await penalties();
		const rows = [...(find('tbody')?.querySelectorAll('tr') ?? [])] as HTMLElement[];
		expect(rows.map((tr) => [...tr.querySelectorAll('td')].slice(0, 5).map((td) => text(td)))).toEqual([
			[
				'Asha Das',
				'Late three days running',
				`4, 5, 6 · ${shortDate('2026-11-06')}`,
				'1 of Casual leave',
				'cancelled: "Doctor’s note" · applied',
			],
			['Asha Das', 'Late three days running', `2, 3 · ${shortDate('2026-11-03')}`, 'a warning', '—'],
			[
				'Asha Das',
				'Late three days running',
				`4, 5, 6 · ${shortDate('2026-11-06')}`,
				'0.5 of without pay',
				'changed to 0: "Traffic" · waiting',
			],
			['Asha Das', 'Late three days running', `4, 5, 6 · ${shortDate('2026-11-06')}`, '0.5 of XX', '—'],
			['Asha Das', 'pnc_added_by_hand', '—', '1 of without pay', 'added: "Walked out" · applied'],
			['Rafiq Ali', 'pnc_added_by_hand', '—', '0.5 of Casual leave', 'added: "Left early" · waiting'],
			['Mitali Sen', 'pnc_none', 'pnc_add'],
			['Imran Khan', 'pnc_no_rules', 'pnc_add'],
		]);
		expect([page.mayEdit(), page.mayCorrect(ASHA), text(find('.help-text'))]).toEqual([
			true,
			true,
			'pnc_help_edit',
		]);
		// Reduce and Cancel only on a penalty with days and no correction yet; Add only on an empty line.
		expect([find('#pnc_reduce_f1'), find('#pnc_reduce_f2'), find('#pnc_reduce_f3')]).toEqual([null, null, null]);
		expect([find('#pnc_reduce_f4') === null, find('#pnc_cancel_f4') === null]).toEqual([false, false]);
		expect([find('#pnc_add_e1'), find('#pnc_add_e2'), find('#pnc_add_e3') === null]).toEqual([null, null, false]);
	});

	it('says so when nobody is in the month, and reads nothing for a month not yet whole', async () => {
		const nobody = await penalties({ view: view({ people: [] }) });
		expect(text(nobody.find('td[colspan="6"]'))).toBe('pnc_nobody');
		const part = await penalties({ month: '2026-1' });
		expect([part.gateway.penalties.mock.calls.length, part.page.lines()]).toEqual([0, []]);
		expect(part.page.leaveName('CL')).toBe('CL');
	});

	it('lets only someone who may change days correct a locked month, and says a correction will be asked for', async () => {
		const locked = view({ lockedAt: '2026-12-01T05:30:00.000Z' });
		const manager = await penalties({ view: locked, permissions: ['attendance.index'] });
		expect([manager.page.mayCorrect(ASHA), manager.find('#pnc_reduce_f4'), manager.find('#pnc_add_e3')]).toEqual([
			false,
			null,
			null,
		]);
		expect(text(manager.find('.help-text'))).toBe('pnc_help_ask');
		const editor = await penalties({ view: locked });
		expect([editor.page.mayCorrect(ASHA), editor.find('#pnc_reduce_f4') === null]).toEqual([true, false]);
		const open = await penalties({ permissions: ['attendance.index'] });
		expect(open.page.mayCorrect(ASHA)).toBe(true);
	});

	it('asks for a correction to the reader’s own month, and offers none there once it is locked', async () => {
		const people = [{ ...ASHA, own: true }, RAFIQ, MITALI];
		const { find, redraw, notifier } = await penalties({ view: view({ people }) });
		find('#pnc_reduce_f4')?.click();
		await redraw();
		expect([text(inModal('.alert-warning')), text(inModal('#pnc_save'))]).toEqual(['pnc_will_ask', 'pnc_ask']);
		await enter(redraw, inModal('#pnc_reason'), 'The bus broke down');
		inModal('#pnc_save')?.click();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(notifier.showSuccess).toHaveBeenCalledWith('pnc_asked');
		const locked = await penalties({ view: view({ people, lockedAt: '2026-12-01T05:30:00.000Z' }) });
		expect([locked.find('#pnc_reduce_f4'), locked.find('#pnc_add_e3') === null]).toEqual([null, false]);
	});

	it('offers to add a penalty up to the month the API names: the month ahead takes none yet', async () => {
		const ahead = await penalties({ month: '2026-12', view: view({ month: '2026-12' }) });
		expect([ahead.page.mayCorrect(ASHA), ahead.page.mayAdd(MITALI), ahead.find('#pnc_add_e3')]).toEqual([
			true,
			false,
			null,
		]);
		const come = await penalties({ month: '2026-12', view: view({ month: '2026-12', addUntil: '2026-12' }) });
		expect([come.page.mayAdd(MITALI), come.find('#pnc_add_e3') === null]).toEqual([true, false]);
		const free = await penalties({ view: view({ addUntil: null }) });
		expect(free.page.mayAdd(MITALI)).toBe(true);
	});

	it('shows the penalties read only to someone who may only see attendance (AC A)', async () => {
		const reader = await penalties({ permissions: ['attendance.export'] });
		expect([
			reader.page.mayCorrect(ASHA),
			reader.find('#pnc_reduce_f4'),
			reader.find('#pnc_add_e3'),
			reader.find('.help-text'),
		]).toEqual([false, null, null, null]);
		expect(reader.page.lines().length).toBeGreaterThan(0);
	});

	it('opens a correction: a reduce from half a day less, a cancel, or an add of half a day of the first leave type', async () => {
		const { page, find, redraw } = await penalties();
		find('#pnc_reduce_f4')?.click();
		await redraw();
		expect(page.form()).toMatchObject({ kind: 'reduce', penaltyId: 'f4', leaveKey: 'CL', days: 0, reason: '' });
		expect(text(inModal('.modal-title'))).toBe('pnc_title_reduce');
		expect([inModal('#pnc_days')?.value, inModal('#pnc_leave'), text(inModal('label[for="pnc_days"]'))]).toEqual([
			'0',
			null,
			'pnc_new_days',
		]);
		find('#pnc_cancel_f4')?.click();
		await redraw();
		expect([page.form()?.kind, inModal('#pnc_days')]).toEqual(['cancel', null]);
		find('#pnc_add_e3')?.click();
		await redraw();
		expect(page.form()).toMatchObject({ kind: 'add', penaltyId: '', leaveKey: 'CL', days: 0.5 });
		expect(optionsOf(inModal('#pnc_leave')).map((o) => [o.value, o.textContent])).toEqual([
			['CL', 'Casual leave'],
			['EL', 'Earned leave'],
			['', 'without pay'],
		]);
		// The label's own word, written with its capital ("Days"), not the unit "days" (3 Dec 2026).
		expect(text(inModal('label[for="pnc_days"]'))).toBe('pnc_days');
		// A penalty of a full day starts its reduce at half a day; a warning starts at half a day too.
		page.open({} as TemplateRef<unknown>, lineOf(penaltyLines(view()), 'f1'), 'reduce');
		expect(page.form()?.days).toBe(0.5);
		page.open({} as TemplateRef<unknown>, lineOf(penaltyLines(view()), 'f2'), 'cancel');
		expect(page.form()?.days).toBe(0.5);
	});

	it('opens an add with pay taken where the store’s State has no leave types', async () => {
		const { page, find, redraw } = await penalties({ view: view({ leaveTypes: [] }) });
		find('#pnc_add_e3')?.click();
		await redraw();
		expect(page.form()?.leaveKey).toBe('');
	});

	it('saves each kind of correction with its reason, at once for an editor, and names a refusal', async () => {
		const { page, gateway, notifier, refs, find, redraw } = await penalties();
		find('#pnc_add_e3')?.click();
		await redraw();
		const save = inModal<HTMLButtonElement>('#pnc_save') as HTMLButtonElement;
		expect([save.disabled, text(save), inModal('.alert-warning')]).toEqual([true, 'save', null]);
		await enter(redraw, inModal('#pnc_leave'), '');
		await enter(redraw, inModal('#pnc_days'), '0');
		await enter(redraw, inModal('#pnc_reason'), '  Ab  ');
		expect(save.disabled).toBe(true);
		await enter(redraw, inModal('#pnc_reason'), '  Walked out early  ');
		save.click();
		await redraw();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(gateway.correctPenalty).toHaveBeenLastCalledWith('e3', '2026-11', {
			kind: 'add',
			leaveKey: null,
			days: 0.5,
			reason: 'Walked out early',
		});
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('pnc_saved');
		expect(refs.at(-1)?.close).toHaveBeenCalled();
		page.setForm({ leaveKey: 'EL', days: 2 });
		await page.save();
		expect(gateway.correctPenalty).toHaveBeenLastCalledWith(
			'e3',
			'2026-11',
			expect.objectContaining({ leaveKey: 'EL', days: 2 }),
		);
		find('#pnc_reduce_f4')?.click();
		page.setForm({ days: -1, reason: 'Bus was late' });
		await page.save();
		expect(gateway.correctPenalty).toHaveBeenLastCalledWith('e1', '2026-11', {
			kind: 'reduce',
			penaltyId: 'f4',
			days: 0,
			reason: 'Bus was late',
		});
		find('#pnc_cancel_f4')?.click();
		page.setForm({ reason: 'Wrong day' });
		await page.save();
		expect(gateway.correctPenalty).toHaveBeenLastCalledWith('e1', '2026-11', {
			kind: 'cancel',
			penaltyId: 'f4',
			reason: 'Wrong day',
		});
		gateway.correctPenalty.mockReturnValueOnce(throwError(() => ({ error: { message: 'penalty_not_found' } })));
		await page.save();
		expect(notifier.showError).toHaveBeenCalledWith('That penalty is no longer on this month. Reload the page.');
		expect(page.busy()).toBe(false);
	});

	it('asks for a correction for someone who may not change days, warning so', async () => {
		const { notifier, find, redraw, page } = await penalties({ permissions: ['attendance.index'] });
		find('#pnc_cancel_f4')?.click();
		await redraw();
		expect([text(inModal('.alert-warning')), text(inModal('#pnc_save'))]).toEqual(['pnc_will_ask', 'pnc_ask']);
		page.setForm({ reason: 'Wrong day' });
		await page.save();
		expect(notifier.showSuccess).toHaveBeenCalledWith('pnc_asked');
	});

	it('saves nothing with no correction open, and saves one set without its pop-up', async () => {
		const { page, gateway } = await penalties();
		page.setForm({ reason: 'Nothing open' });
		await page.save();
		expect([page.form(), gateway.correctPenalty.mock.calls.length]).toEqual([null, 0]);
		page.form.set({ person: MITALI, kind: 'cancel', penaltyId: 'f9', leaveKey: '', days: 0, reason: 'Wrong day' });
		await page.save();
		expect(gateway.correctPenalty).toHaveBeenCalledTimes(1);
	});
});
