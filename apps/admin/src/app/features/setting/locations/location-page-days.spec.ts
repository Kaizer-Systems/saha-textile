import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { expect, it } from 'vitest';

import { ReportsGateway } from '@core/accounts/reports.gateway';
import { CashGateway } from '@core/cash/cash.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { LocationPageView } from './location-page';

/** 01:30 on 1 April 2027 in India, still 31 March in UTC. */
const NIGHT = '2027-03-31T20:00:00.000Z';

it('writes a location’s orders and transfers with their day in India', async () => {
	const location = {
		location: { id: 'loc_grh', name: 'Gariahat store', shortCode: 'GRH', store: true, active: true },
		gstin: null,
		stockValuePaise: 0,
		pieces: 0,
		openOrders: 1,
		cashToday: { state: 'none', openedAt: null },
		people: [],
		orders: [
			{ id: 'ord_1', orderNumber: 'ST-7', placedAt: NIGHT, buyerName: 'Priya', status: 'placed', totalINR: 100 },
		],
		transfers: [
			{
				id: 'trf_1',
				number: 'TR/1',
				fromName: 'Barasat',
				toName: 'Gariahat',
				status: 'sent',
				pieces: 2,
				createdAt: NIGHT,
			},
		],
		mayEdit: false,
	};
	TestBed.configureTestingModule({
		imports: [LocationPageView, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'loc_grh' })) } },
			{
				provide: LocationsGateway,
				useValue: { page: () => of(location), stockHere: () => of({ items: [], total: 0 }) },
			},
			{ provide: CashGateway, useValue: {} },
			{ provide: ReportsGateway, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: signal([]) } },
			{ provide: NotificationService, useValue: {} },
		],
	});
	const fixture = TestBed.createComponent(LocationPageView);
	const days = async (tab: 'orders' | 'transfers') => {
		fixture.componentInstance.tab.set(tab);
		for (let i = 0; i < 4; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
			await fixture.whenStable();
		}
		return (fixture.nativeElement as HTMLElement).querySelector('tbody td.text-nowrap')?.textContent?.trim();
	};
	expect([await days('orders'), await days('transfers')]).toEqual(['1 Apr 2027', '1 Apr 2027']);
});
