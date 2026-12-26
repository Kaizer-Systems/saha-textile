import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { setDateLanguage } from '@core/i18n/date-language';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderCreditReminders } from './order-credit-reminders';

/** The Credit card's reminders (Order to Invoice brief, picture 18, with the schedule of 24 Dec 2026). */

const words = {
	ord_credit_reminders: 'Next reminders:',
	ord_credit_reminders_wait: 'They start once the tax invoice is sent.',
	ord_credit_reminders_off: 'Reminders are switched off.',
	ord_credit_reminders_next: '{{days}}. After the due day, every {{every}} days until it is paid.',
	ord_credit_reminders_next_daily: '{{days}}. After the due day, every day until it is paid.',
	ord_credit_remind_now: 'Send a reminder now',
	ord_credit_reminder_sent: 'Reminder for {{number}} sent',
	ord_problem_reminder_already_sent: 'One already went today',
	ord_problem_reminder_no_email: 'The buyer has no email',
	ord_action_failed: 'It did not work',
};
const unpaid = (reminders: Record<string, unknown> = {}) => ({
	invoiceId: 'inv_1',
	invoiceNumber: 'TI/26-27/000002',
	reminders: {
		on: true,
		firstSentOn: '2026-12-21',
		next: ['2026-12-28', '2027-01-04', '2027-01-11'],
		overdueEveryDays: 2,
		...reminders,
	},
});
const refusal = (code: string) => ({ error: { error: { issues: [{ code }] } } });

function card(reminders: Record<string, unknown> = {}, permissions: string[] = ['order.send']) {
	const send = vi.fn((..._args: [string, string]) => of({ ok: true }) as unknown);
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderCreditReminders,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: LocationsGateway,
				useValue: { chip: () => of({ current: null, choices: [], lookOnly: [], maySeeAll: true }) },
			},
			{ provide: OrdersGateway, useValue: { sendPaymentReminder: send } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: signal(permissions) } },
		],
	});
	const fixture = TestBed.createComponent(OrderCreditReminders);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.componentRef.setInput('unpaid', unpaid(reminders));
	const sent = vi.fn();
	fixture.componentInstance.sent.subscribe(sent);
	fixture.detectChanges();
	const host = fixture.nativeElement as HTMLElement;
	return {
		c: fixture.componentInstance,
		send,
		notifier,
		sent,
		text: () => (host.querySelector('#ord_credit_reminders')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
		button: () => host.querySelector<HTMLButtonElement>('#ord_credit_remind_now'),
	};
}

describe('the Credit card’s reminders', () => {
	afterEach(() => setDateLanguage('en'));

	it('names the next days, the year with the last of each year, and the gap past the due day', () => {
		expect(card().text()).toBe(
			'Next reminders: 28 Dec 2026, 4 Jan and 11 Jan 2027. After the due day, every 2 days until it is paid.',
		);
		expect(card({ next: ['2027-01-04'], overdueEveryDays: 1 }).text()).toBe(
			'Next reminders: 4 Jan 2027. After the due day, every day until it is paid.',
		);
		expect(card({ next: [] }).c.daysWords()).toBe('. After the due day, every 2 days until it is paid.');
	});

	it('writes the months in the admin’s language, with English digits', () => {
		setDateLanguage('bn');
		const days = card().c.daysWords();
		expect(days).toContain('4 জানু');
		expect(days).toContain('2027');
		expect(days).not.toContain('Jan');
	});

	it('says when there are none: before the invoice is sent, and while they are switched off', () => {
		const waiting = card({ firstSentOn: null });
		expect([waiting.text(), waiting.button()?.disabled]).toEqual([
			'They start once the tax invoice is sent.',
			true,
		]);
		const off = card({ on: false });
		expect([off.text(), off.button()?.disabled]).toEqual(['Reminders are switched off.', true]);
		// Sending is Orders › Send: without it the card only says the days.
		expect(card({}, []).button()).toBeNull();
	});

	it('sends one now, says so and has the page read the order again', async () => {
		const { c, send, notifier, sent, button } = card();
		button()?.click();
		await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
		expect(send).toHaveBeenCalledExactlyOnceWith('ord_1', 'inv_1');
		expect(notifier.showSuccess).toHaveBeenCalledWith('Reminder for TI/26-27/000002 sent');
		expect(c.busy()).toBe(false);
		// A second press while the first is on its way sends nothing.
		c.busy.set(true);
		await c.send();
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('says why none went, and reads the order again when someone else was first', async () => {
		for (const [code, shown, again] of [
			['reminder_already_sent', 'One already went today', 1],
			['reminder_no_email', 'The buyer has no email', 0],
			['anything_else', 'It did not work', 0],
		] as const) {
			const { c, send, notifier, sent } = card();
			send.mockReturnValueOnce(throwError(() => refusal(code)));
			await c.send();
			expect(notifier.showError).toHaveBeenCalledWith(shown);
			expect(sent).toHaveBeenCalledTimes(again);
			expect(c.busy()).toBe(false);
		}
	});
});
