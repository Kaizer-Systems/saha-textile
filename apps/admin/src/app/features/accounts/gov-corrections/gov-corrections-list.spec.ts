import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GovCorrectionsGateway } from '@core/accounts/gov-corrections.gateway';
import { AuthStore } from '@core/state/auth.store';

import { GovCorrectionsListPage } from './gov-corrections-list';

/** Accounts › Government corrections (E7b, picture g1-corrections-list). */

const row = (over: Record<string, unknown> = {}) => ({
	id: 'gc_1',
	number: 'GC/26-27/0001',
	tax: 'income_tax',
	form: 'assessment_order',
	period: { kind: 'year', year: '2023-24' },
	returnType: null,
	foundBy: 'department',
	whatWasWrong: 'Cash deposits not explained',
	demand: { taxPaise: 12_000_000, interestPaise: 4_320_000, lateFeePaise: 0, penaltyPaise: 6_000_000 },
	status: 'under_appeal',
	...over,
});

function setup(options: { permissions?: string[]; total?: number; saved?: unknown } = {}) {
	const list = vi.fn(() =>
		of({
			items: [row(), row({ id: 'gc_2', status: 'paid', foundBy: 'us', form: 'drc03' })],
			total: options.total ?? 2,
			counts: { all: 2 },
		}),
	);
	const start = vi.fn(async () => undefined);
	const modals = {
		open: vi.fn(() => ({
			componentInstance: { start },
			result:
				options.saved === undefined ? Promise.reject(new Error('dismissed')) : Promise.resolve(options.saved),
		})),
	};
	const queryClient = new QueryClient();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [GovCorrectionsListPage, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideRouter([]),
			provideTanStackQuery(queryClient),
			{ provide: GovCorrectionsGateway, useValue: { list } },
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? ['accounts.post']) } },
		],
	});
	TestBed.overrideComponent(GovCorrectionsListPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(GovCorrectionsListPage);
	const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
	return { fixture, page: fixture.componentInstance, list, modals, start, navigate };
}

describe('the government corrections register (g1)', () => {
	it('asks for the chip and page, and words each row: period, who found it, the late fee or penalty, the pill', async () => {
		const { fixture, page, list } = setup({ total: 60 });
		expect([page.pages(), page.rows()]).toEqual([1, []]);
		fixture.detectChanges();
		await vi.waitFor(() => expect(page.list.data()).toBeTruthy());
		expect(page.pages()).toBe(3);
		expect(list).toHaveBeenCalledWith({ filter: 'all', page: 1, pageSize: 25 });
		const [first, second] = page.rows();
		expect(first).toMatchObject({
			foundBy: 'en.govc_found_income_tax',
			tone: 'pending',
			lateOrPenaltyPaise: 6_000_000,
		});
		expect(second).toMatchObject({
			foundBy: 'en.govc_found_us',
			tone: 'success',
			subtitle: 'Cash deposits not explained',
		});
		page.page.set(2);
		page.setFilter('under_appeal');
		expect([page.filter(), page.page()]).toEqual(['under_appeal', 1]);
		expect([page.canRecord(), setup({ permissions: [] }).page.canRecord()]).toEqual([true, false]);
		expect(page.figure(0)).toBe('—');
	});

	it('opens Add a correction, and a saved one opens its page', async () => {
		const saved = setup({ saved: { id: 'gc_9' } });
		await saved.page.add();
		expect(saved.start).toHaveBeenCalledWith();
		expect(saved.navigate).toHaveBeenCalledWith(['/accounts/gov-corrections', 'gc_9']);
		const dismissed = setup();
		await dismissed.page.add();
		expect(dismissed.navigate).not.toHaveBeenCalled();
	});
});
