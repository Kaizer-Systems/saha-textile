import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { MailboxGateway } from '@core/mailboxes/mailbox.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { MailboxSettingsPanel } from './mailbox-settings';
import en from '../../../../public/assets/i18n/en.json';

import type { MailboxVacation } from '@saha-textile/contracts';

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
		saveVacation: vi.fn((_mailbox: string, reply: MailboxVacation) => of(reply)),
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
		set: { imports: [TranslocoTestingModule, DateBox], schemas: [NO_ERRORS_SCHEMA] },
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
	const box = (end: 'first' | 'last') => el.querySelector(`#inbox_vacation_${end}`) as HTMLInputElement;
	const pick = async (end: 'first' | 'last', day: string) => {
		pickDay(box(end), day);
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

it('a reply switched on has picked days that work: a last day still to come, after the first', async () => {
	const { gateway, box, pick, turn, save } = await open(REPLY);
	expect([box('first').type, box('first').readOnly]).toEqual(['text', true]);
	writeInto(box('last'), '2099-01-01');
	await pick('last', '2026-12-25');
	// While it is off nobody is answered, so its days may be anything.
	expect(saidBy(box('last')).why).toBeUndefined();
	await turn(true);
	expect(saidBy(box('last')).why).toContain('Last day 25 Dec 2026 has already passed.');
	await save();
	expect(gateway.saveVacation).not.toHaveBeenCalled();
	await pick('first', '2026-12-31');
	await pick('last', '2026-12-30');
	expect(saidBy(box('last')).why).toContain('Last day 30 Dec 2026 is not after the start (31 Dec 2026).');
	await pick('last', '2026-12-31');
	expect(saidBy(box('last')).why).toBeUndefined();
	await save();
	expect(gateway.saveVacation).toHaveBeenCalledWith('mbx-care', {
		...REPLY,
		enabled: true,
		startTime: '2026-12-30T18:30:00.000Z',
		endTime: '2026-12-31T18:30:00.000Z',
	});
});

it('one that is on keeps the days it is on with, and can always be switched off', async () => {
	const { gateway, box, pick, turn, save } = await open(ON);
	expect([saidBy(box('first')), saidBy(box('last'))]).toEqual([
		{ day: 'Sun, 20 Dec 2026', why: undefined },
		{ day: 'Mon, 28 Dec 2026', why: undefined },
	]);
	await save();
	expect(gateway.saveVacation).toHaveBeenLastCalledWith('mbx-care', ON);
	await pick('last', '2026-12-24');
	await save();
	expect(gateway.saveVacation).toHaveBeenCalledTimes(1);
	await turn(false);
	await save();
	expect(gateway.saveVacation).toHaveBeenLastCalledWith('mbx-care', {
		...ON,
		enabled: false,
		endTime: '2026-12-24T18:30:00.000Z',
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
