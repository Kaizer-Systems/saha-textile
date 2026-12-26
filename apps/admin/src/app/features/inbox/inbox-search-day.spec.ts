import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal, NgbOffcanvas } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { MailboxGateway } from '@core/mailboxes/mailbox.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { Inbox } from './inbox';
import en from '../../../../public/assets/i18n/en.json';

/** "Date within … of": the Inbox's search by a mail's day (date rules, Part 9). */

const idle = vi.hoisted(() => () => ({
	data: () => undefined,
	isPending: () => false,
	isError: () => false,
	isSuccess: () => false,
	dataUpdatedAt: () => 0,
	error: () => null,
	refetch: vi.fn(),
}));
vi.mock('@tanstack/angular-query-experimental', () => ({ QueryClient: class {}, injectQuery: idle }));
vi.mock('@core/mailboxes/mailbox.gateway', async (original) => ({
	...(await original<object>()),
	injectInboxSummaryQuery: idle,
}));

/** The search's own box, as inbox.html has it. */
const BOX = `<app-date-box boxId="inbox_search_date" field="inboxSearch.date" [value]="searchFields().date"
	(valueChange)="setSearchField('date', $event)" />`;

it('searches from a picked day up to today, and keeps the options open for a later one', async () => {
	const router = { navigate: vi.fn(async (..._args: unknown[]) => true) };
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayLimits('2026-12-26').provider,
			{ provide: MailboxGateway, useValue: {} },
			{ provide: QueryClient, useValue: {} },
			{ provide: NotificationService, useValue: {} },
			{ provide: ToastrService, useValue: {} },
			{ provide: Router, useValue: router },
			{
				provide: ActivatedRoute,
				useValue: {
					paramMap: of(convertToParamMap({ mailbox: 'care', folder: 'inbox' })),
					queryParamMap: of(convertToParamMap({})),
				},
			},
			{ provide: NgbModal, useValue: {} },
			{ provide: NgbOffcanvas, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: signal(['mailbox.use']) } },
		],
	});
	TestBed.overrideComponent(Inbox, { set: { imports: [DateBox], template: BOX } });
	const fixture = TestBed.createComponent(Inbox);
	const page = fixture.componentInstance;
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const options = { close: vi.fn() };
	const box = (fixture.nativeElement as HTMLElement).querySelector('#inbox_search_date') as HTMLInputElement;
	page.setSearchField('from', 'rahul');
	writeInto(box, '2026-12-01');
	await shown();
	expect(page.searchFields().date).toBe('');
	pickDay(box, '2026-12-27');
	await shown();
	expect(saidBy(box).why).toContain('Date 27 Dec 2026 is after today.');
	router.navigate.mockClear();
	page.searchWithOptions(options);
	page.createFilter(options);
	expect([options.close.mock.calls.length, router.navigate.mock.calls.length]).toEqual([0, 0]);
	pickDay(box, '2026-12-20');
	await shown();
	expect(saidBy(box)).toEqual({ day: 'Sun, 20 Dec 2026', why: undefined });
	page.searchWithOptions(options);
	expect(options.close).toHaveBeenCalledTimes(1);
	expect(router.navigate).toHaveBeenLastCalledWith(expect.arrayContaining(['/inbox', 'all']), {
		queryParams: { q: expect.stringMatching(/^from:rahul after:2026\/12\/\d\d before:2026\/12\/\d\d$/) },
	});
});
