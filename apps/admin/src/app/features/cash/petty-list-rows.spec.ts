import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CashGateway } from '@core/cash/cash.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { CashPettyListPage } from './petty-list';

/** What Petty expenses says of an expense's GST, and of one paid in cash above the day's limit for one person. */

const expense = (id: string, over: Record<string, unknown> = {}) => ({
	id,
	number: `PC/26-27/${id}`,
	date: '2026-11-23',
	boxName: 'Till',
	headName: 'Delivery',
	paidTo: 'Test Rider',
	whatFor: 'Parcel <one>',
	amountPaise: 1_200_000,
	gst: null,
	byName: 'Test User',
	...over,
});

async function rowsOf(items: unknown[]) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			CashPettyListPage,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						cash_gst_not_claimed: '{{amount}}, not claimed',
						cash_over_limit_kept: 'Above the cash limit: {{answer}}',
						cash_not_deductible: 'Paid anyway, not deductible',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: CashGateway,
				useValue: {
					petty: vi.fn(() => of({ items, total: items.length, totalPaise: 0 })),
					choices: vi.fn(() => of({ boxes: [] })),
				},
			},
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['cash.index']) } },
		],
	});
	TestBed.overrideComponent(CashPettyListPage, { set: { template: '' } });
	const fixture = TestBed.createComponent(CashPettyListPage);
	fixture.detectChanges();
	const page = fixture.componentInstance;
	await vi.waitFor(() => expect(page.tableConfig().data).toHaveLength(items.length));
	return page.tableConfig().data;
}

describe('a petty expense’s GST', () => {
	it('is said to be not claimed when its credit is blocked', async () => {
		const gst = { cgstPaise: 900, sgstPaise: 900, igstPaise: 0 };
		const rows = await rowsOf([
			expense('1', { gst: { ...gst, credit: 'claim' } }),
			expense('2', { gst: { ...gst, credit: 'blocked' } }),
			expense('3'),
		]);
		expect(rows.map((row) => row['gstText'])).toEqual(['₹18.00', '₹18.00, not claimed', '—']);
	});
});

describe('an expense above the limit on cash to one person', () => {
	it('says under what it was for how that was answered: the exception picked, or not deductible', async () => {
		const rows = await rowsOf([
			expense('1'),
			expense('2', { cashOverLimit: { exception: { key: 'x', name: 'Bank holiday & strike' } } }),
			expense('3', { cashOverLimit: { exception: null } }),
			expense('4', { whatFor: '', cashOverLimit: { exception: null } }),
		]);
		expect(rows.map((row) => row['whatForText'])).toEqual([
			'Parcel &lt;one&gt;',
			'Parcel &lt;one&gt;<br>Above the cash limit: Bank holiday &amp; strike',
			'Parcel &lt;one&gt;<br>Above the cash limit: Paid anyway, not deductible',
			'Above the cash limit: Paid anyway, not deductible',
		]);
	});
});
