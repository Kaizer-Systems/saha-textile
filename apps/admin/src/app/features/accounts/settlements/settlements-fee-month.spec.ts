// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { afterEach, expect, it, vi } from 'vitest';

import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { SettlementsPage } from './settlements-page';

afterEach(() => vi.useRealTimers());

it.each([
	['the last second of March', '2027-03-31T18:29:59.000Z', '2027-03'],
	['midnight on 1 April', '2027-03-31T18:30:00.000Z', '2027-04'],
	['a second before 05:30 on 1 April', '2027-03-31T23:59:59.000Z', '2027-04'],
])('opens the providers’ fee invoices on the month it is in India (%s)', (_when, now, month) => {
	vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			dayRules(istDay(new Date())).provider,
			provideTanStackQuery(new QueryClient()),
			{ provide: SettlementsGateway, useValue: { list: () => of({ items: [] }) } },
			{ provide: LocationsGateway, useValue: { list: () => of([]) } },
			{ provide: NgbModal, useValue: {} },
			{ provide: NotificationService, useValue: {} },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		],
	});
	TestBed.overrideComponent(SettlementsPage, { set: { imports: [], template: '' } });
	expect(TestBed.createComponent(SettlementsPage).componentInstance.feeMonth()).toBe(month);
});
