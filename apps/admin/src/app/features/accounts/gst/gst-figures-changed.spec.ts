import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { FIGURES_CHANGED, gstProblem } from './gst-returns-page';
import { Gstr1Page } from './gstr1-page';
import { Gstr3bPage } from './gstr3b-page';

/**
 * Copy check 6 (owner, C1, 19 Dec 2026): Approve refuses a return whose books changed after Prepare. The return pages
 * show it as the admin's usual warning alert above the tables until it is prepared again (or another step goes through).
 */

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};
const changed = { error: { message: 'gst_return_figures_changed' } };
const draft = (returnType: string) => ({
	id: 'd1',
	gstRegistrationId: 'reg_wb',
	gstin: '19ABCDE1234F1Z5',
	returnType,
	month: '2026-11',
	status: 'checked',
	summary: [],
	problems: [],
	portal: {},
	preparedBy: 'u1',
	preparedAt: '2026-12-02T05:30:00.000Z',
	checkedBy: 'u2',
	checkedAt: '2026-12-02T06:30:00.000Z',
	approvedBy: null,
	approvedAt: null,
	preparedByName: 'Asha',
	checkedByName: 'Rina',
	approvedByName: '',
	arn: null,
	filedOn: null,
	setOff: null,
	adjustments: [],
	version: 1,
});

function mount<T>(component: Type<T>, returnType: string) {
	TestBed.resetTestingModule();
	const gst = {
		one: vi.fn(() => of(draft(returnType))),
		step: vi.fn(() => throwError(() => changed)),
		prepare: vi.fn(() => of(draft(returnType))),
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
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			provideRouter([]),
			{ provide: GstReturnsGateway, useValue: gst },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: BanksGateway, useValue: { list: vi.fn(() => of([])) } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: AuthStore,
				useValue: { permissions: signal(['accounts.edit', 'accounts.post', 'accounts.lock']) },
			},
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'd1' })) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(component);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, gst, notifier };
}

const warning = (root: HTMLElement) =>
	[...root.querySelectorAll('.alert.alert-warning')].map((node) => node.textContent?.trim());

describe('a return whose books changed after Prepare (copy check 6)', () => {
	it('words the refusal as its own problem', () => {
		expect(gstProblem(changed)).toBe(FIGURES_CHANGED);
	});

	for (const [name, component, returnType] of [
		['GSTR-1', Gstr1Page, 'GSTR-1'],
		['GSTR-3B', Gstr3bPage, 'GSTR-3B'],
	] as const)
		it(`shows the warning on the ${name} page until it is prepared again`, async () => {
			const { fixture, page, notifier } = mount<Gstr1Page | Gstr3bPage>(component, returnType);
			await settle(fixture);
			const d = page.draft.data() as never;
			expect(await page.step(d, 'approved')).toBe(false);
			await settle(fixture);
			expect(notifier.showError).toHaveBeenCalledWith(FIGURES_CHANGED);
			expect(page.figuresChanged()).toBe(true);
			expect(warning(fixture.nativeElement)).toEqual([FIGURES_CHANGED]);
			expect(await page.prepareAgain(d)).toBe(true);
			await settle(fixture);
			expect(page.figuresChanged()).toBe(false);
			expect(warning(fixture.nativeElement)).toEqual([]);
		});

	it('keeps the warning away for any other refusal', async () => {
		const { fixture, page, gst } = mount(Gstr1Page, 'GSTR-1');
		gst.step.mockReturnValue(throwError(() => ({ error: { message: 'gst_return_has_problems' } })));
		await settle(fixture);
		expect(await page.step(page.draft.data() as never, 'approved')).toBe(false);
		expect(page.figuresChanged()).toBe(false);
	});
});
