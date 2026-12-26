// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { GST_KEYS, GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { runtimeConfig } from '@core/config/runtime-config';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { FIGURES_CHANGED, changeLine, gstProblem } from './gst-returns-page';
import { Gstr1Page } from './gstr1-page';
import { Gstr3bPage } from './gstr3b-page';

import type { GstReturnChange } from '@saha-textile/contracts';

/**
 * Copy check 6, brief round 4 G4a (owner, 19 Dec 2026, "checked when the return opens and again when it is moved on"):
 * a return whose books changed after Prepare shows the admin's yellow warning listing what changed, with Prepare again
 * inside it, and the next step (Accountant checked, Approve) waits while the figures differ.
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const refused = { error: { message: 'gst_return_figures_changed' } };
const issued: GstReturnChange = {
	number: 'INV/26-27/000431',
	kind: 'invoice',
	change: 'issued',
	at: '2026-10-31T13:40:00.000Z',
	tables: ['7', '12', '13'],
};
const cancelled: GstReturnChange = { ...issued, number: 'INV/26-27/000398', change: 'cancelled', tables: [] };
const draft = (returnType: string, status = 'checked') => ({
	id: 'd1',
	gstRegistrationId: 'reg_wb',
	gstin: '19ABCDE1234F1Z5',
	returnType,
	month: '2026-10',
	status,
	summary: [],
	problems: [],
	portal: {},
	preparedBy: 'u1',
	preparedAt: '2026-10-31T12:00:00.000Z',
	checkedBy: null,
	checkedAt: null,
	approvedBy: null,
	approvedAt: null,
	preparedByName: 'Asha',
	checkedByName: '',
	approvedByName: '',
	arn: null,
	filedOn: null,
	setOff: null,
	adjustments: [],
	// Nothing stops it being marked filed, and no filing to take back.
	filing: { waits: null, canTakeBack: false, canRecordOutside: false },
	version: 1,
});

function mount<T>(component: Type<T>, returnType: string, status = 'checked', changed = true) {
	TestBed.resetTestingModule();
	const gst = {
		one: vi.fn(() => of(draft(returnType, status))),
		changes: vi.fn(() => of({ changed, documents: changed ? [issued, cancelled] : [] })),
		step: vi.fn(() => throwError(() => refused)),
		prepare: vi.fn(() => of(draft(returnType, 'prepared'))),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			component,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: GstReturnsGateway, useValue: gst },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: BanksGateway, useValue: { list: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: {
					permissions: signal(['accounts.edit', 'accounts.post', 'accounts.lock', 'gst_return.approve']),
					administrator: signal(false),
				},
			},
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'd1' })) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, gst, notifier };
}

const root = (fixture: { nativeElement: unknown }) => fixture.nativeElement as HTMLElement;
const button = (fixture: { nativeElement: unknown }, id: string) =>
	root(fixture).querySelector<HTMLButtonElement>(`#${id}`);

describe('what changed since a GST return was prepared (round 4 G4a)', () => {
	it('words each document, with the tables it touches when the return names them', () => {
		const t = (key: string, params?: Record<string, unknown>) => `${key}${params ? JSON.stringify(params) : ''}`;
		expect(changeLine(issued, t)).toContain('gst_changed_issued');
		expect(changeLine(issued, t)).toContain(
			'"tables":" (gst_changed_table_7, gst_changed_table_12, gst_changed_table_13)"',
		);
		expect(changeLine(cancelled, t)).toContain('gst_changed_cancelled');
		expect(changeLine(cancelled, t)).toContain('"tables":""');
		expect(gstProblem(refused)).toBe(FIGURES_CHANGED);
	});

	for (const [name, component, returnType] of [
		['GSTR-1', Gstr1Page, 'GSTR-1'],
		['GSTR-3B', Gstr3bPage, 'GSTR-3B'],
	] as const)
		it(`shows the warning on the ${name} page, greys Approve, and prepares again from inside it`, async () => {
			const { fixture, page, gst } = mount<Gstr1Page | Gstr3bPage>(component, returnType);
			await settle(fixture);
			expect(gst.changes).toHaveBeenCalledWith('d1');
			const alert = root(fixture).querySelector('#gst_figures_changed');
			expect(alert?.textContent).toContain('gst_changed_lead');
			expect(alert?.querySelectorAll('.small')).toHaveLength(2);
			expect(page.changeLines()).toHaveLength(2);
			expect(button(fixture, 'gst_approve')?.disabled).toBe(true);
			alert?.querySelector<HTMLButtonElement>('button')?.click();
			await settle(fixture);
			expect(gst.prepare).toHaveBeenCalled();
		});

	it('keeps Accountant checked waiting on a draft whose figures changed', async () => {
		const { fixture } = mount(Gstr1Page, 'GSTR-1', 'prepared');
		await settle(fixture);
		expect(button(fixture, 'gst_checked')?.disabled).toBe(true);
	});

	for (const [name, component, returnType] of [
		['GSTR-1', Gstr1Page, 'GSTR-1'],
		['GSTR-3B', Gstr3bPage, 'GSTR-3B'],
	] as const)
		it(`reads the books again when a step is refused on the ${name} page because they moved while it was open`, async () => {
			const { fixture, page, gst, notifier } = mount<Gstr1Page | Gstr3bPage>(
				component,
				returnType,
				'checked',
				false,
			);
			await settle(fixture);
			expect(root(fixture).querySelector('#gst_figures_changed')).toBeNull();
			expect(button(fixture, 'gst_approve')?.disabled).toBe(false);
			const calls = gst.changes.mock.calls.length;
			expect(await page.step(page.draft.data() as never, 'approved')).toBe(false);
			expect(gst.changes.mock.calls.length).toBe(calls + 1);
			expect(notifier.showError).toHaveBeenCalledWith(FIGURES_CHANGED);
			// Any other refusal leaves the check as it is.
			gst.step.mockReturnValue(throwError(() => ({ error: { message: 'gst_return_has_problems' } })));
			await page.step(page.draft.data() as never, 'approved');
			expect(gst.changes.mock.calls.length).toBe(calls + 1);
		});

	for (const [name, component, returnType] of [
		['GSTR-1', Gstr1Page, 'GSTR-1'],
		['GSTR-3B', Gstr3bPage, 'GSTR-3B'],
	] as const)
		it(`never checks a return approved by the CA on the ${name} page`, async () => {
			const { fixture, page, gst } = mount<Gstr1Page | Gstr3bPage>(component, returnType, 'approved');
			await settle(fixture);
			expect(gst.changes).not.toHaveBeenCalled();
			expect(page.changed()).toBe(false);
			expect(page.changeLines()).toEqual([]);
		});
});

describe('the changes route in the GST gateway (round 4 G4a)', () => {
	it('names its key and reads the draft’s changes', () => {
		expect(GST_KEYS.changes('d1')).toEqual(['gst-returns', 'changes', 'd1']);
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [provideHttpClient(), provideHttpClientTesting()],
		});
		const gateway = TestBed.inject(GstReturnsGateway);
		const http = TestBed.inject(HttpTestingController);
		let answer: unknown;
		gateway.changes('d/1').subscribe((value) => (answer = value));
		http.expectOne(`${runtimeConfig.apiUrl}/admin/accounts/gst/returns/d%2F1/changes`).flush({
			changed: false,
			documents: [],
		});
		expect(answer).toEqual({ changed: false, documents: [] });
		http.verify();
	});
});
