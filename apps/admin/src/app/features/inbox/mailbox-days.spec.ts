import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickRange, rangeSaid, refusedDay } from '@core/date-rules/day-limits.testing';
import { MailboxGateway } from '@core/mailboxes/mailbox.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { RangeBox } from '@shared/ui/range-box/range-box';

import { MailboxSettingsPanel } from './mailbox-settings';
import en from '../../../../public/assets/i18n/en.json';

import type { MailboxVacation, MailboxVacationWrite } from '@saha-textile/contracts';

/** The first and last day of a mailbox's automatic reply (date rules, Part 9). */

const TODAY = '2026-12-26';
const REPLY: MailboxVacation = {
	enabled: false,
	subject: 'Closed',
	message: 'Closed for Puja',
	contactsOnly: false,
	domainOnly: false,
	startTime: null,
	endTime: null,
};
/** On from 20 to 28 December; Gmail keeps the end as the first moment of the 29th. */
const ON: MailboxVacation = {
	...REPLY,
	enabled: true,
	startTime: '2026-12-19T18:30:00.000Z',
	endTime: '2026-12-28T18:30:00.000Z',
};

async function open(vacation: MailboxVacation) {
	const gateway = {
		mailboxSettings: vi.fn(() =>
			of({ filters: [], vacation, signature: { address: 'care@shop.test', html: '', editable: false } }),
		),
		saveVacation: vi.fn((_mailbox: string, { asRead: _read, ...reply }: MailboxVacationWrite) => of(reply)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			dayLimits(TODAY, {
				first: { on: TODAY, why: 'before_now' },
				last: { on: '2027-12-26', why: 'beyond_horizon' },
			}).provider,
			{ provide: MailboxGateway, useValue: gateway },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	TestBed.overrideComponent(MailboxSettingsPanel, {
		set: { imports: [TranslocoTestingModule, RangeBox], schemas: [NO_ERRORS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(MailboxSettingsPanel);
	fixture.componentRef.setInput('mailboxId', 'mbx-care');
	fixture.componentRef.setInput('address', 'care@shop.test');
	const page = fixture.componentInstance;
	page.tab.set('vacation');
	const shown = async () => {
		for (let turn = 0; turn < 3; turn += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		fixture.detectChanges();
	};
	await shown();
	const el = fixture.nativeElement as HTMLElement;
	const box = () => el.querySelector('#inbox_vacation_days') as HTMLElement;
	const pick = async (from: string, to = '') => {
		pickRange(box(), from, to);
		await shown();
	};
	const turn = async (on: boolean) => {
		page.editVacation('enabled', on);
		await shown();
	};
	const save = async () => {
		await page.saveVacation();
		await shown();
	};
	return { gateway, box, pick, turn, save, said: () => el.querySelector('.alert-warning')?.textContent?.trim() };
}

it('a reply switched on has picked days that work: from today on, the last not before the first', async () => {
	const { gateway, box, pick, turn, save } = await open(REPLY);
	expect([box().tagName, rangeSaid(box())]).toEqual([
		'A',
		{ days: 'Start date → End date', times: [], why: undefined },
	]);
	await pick('2026-12-20', '2026-12-25');
	// While it is off nobody is answered, so its days may be anything.
	expect(rangeSaid(box()).why).toBeUndefined();
	await turn(true);
	expect(rangeSaid(box()).why).toContain('First day 20 Dec 2026 has already passed.');
	await save();
	expect(gateway.saveVacation).not.toHaveBeenCalled();
	await pick('2026-12-31', '2026-12-30');
	expect(rangeSaid(box()).why).toContain('First day 31 Dec 2026 is not before the end (30 Dec 2026).');
	await pick('2026-12-31', '2026-12-31');
	expect(rangeSaid(box()).why).toBeUndefined();
	await save();
	expect(gateway.saveVacation).toHaveBeenCalledWith('mbx-care', {
		...REPLY,
		enabled: true,
		startTime: '2026-12-30T18:30:00.000Z',
		endTime: '2026-12-31T18:30:00.000Z',
		asRead: REPLY,
	});
});

it('one that is on keeps the days it is on with, and can always be switched off', async () => {
	const { gateway, box, pick, turn, save } = await open(ON);
	expect(rangeSaid(box())).toEqual({ days: '20 Dec – 28 Dec 2026', times: [], why: undefined });
	await save();
	expect(gateway.saveVacation).toHaveBeenLastCalledWith('mbx-care', { ...ON, asRead: ON });
	await pick('2026-12-20', '2026-12-24');
	expect(rangeSaid(box()).why).toContain('Last day 24 Dec 2026 has already passed.');
	await save();
	expect(gateway.saveVacation).toHaveBeenCalledTimes(1);
	await turn(false);
	await save();
	expect(gateway.saveVacation).toHaveBeenLastCalledWith('mbx-care', {
		...ON,
		enabled: false,
		endTime: '2026-12-24T18:30:00.000Z',
		asRead: ON,
	});
});

it('says the API’s refusal of a day in the same words', async () => {
	const { gateway, save, said } = await open(ON);
	gateway.saveVacation.mockReturnValueOnce(
		throwError(() => refusedDay('vacation.endTime', '2026-12-24', 'before_now')) as never,
	);
	await save();
	expect(said()).toContain('Last day 24 Dec 2026 has already passed.');
});
