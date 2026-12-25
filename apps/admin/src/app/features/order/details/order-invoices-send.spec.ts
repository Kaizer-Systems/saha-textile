import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { InvoicesGateway } from '@core/accounts/invoices.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { ORDERS_KEY, OrdersGateway } from '@core/orders/orders.gateway';
import { shortDateTime } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderInvoicesCard } from './order-invoices';

import type { OrderTaxInvoice } from '@saha-textile/contracts';

/** "Send tax invoice" on the order page (owner, 24 Dec 2026), and what an invoice on credit still owes (picture 18). */

const invoice = {
	id: 'ti_1',
	orderId: 'ord_1',
	number: 'TI/26-27/000001',
	date: '2026-11-23',
	locationId: 'loc_bar',
	locationName: 'Barasat warehouse',
	lines: [{ quantity: 2, unit: 'PCS' }],
	totalINR: 4_600,
	status: 'issued',
} as unknown as OrderTaxInvoice;
const mail = (key: string, stage: string, at: string, to: string | null = 'accounts@rang-mahal.test') => ({
	key,
	stage,
	at,
	to,
});
const words = {
	inv_due_by: 'payment due by',
	inv_not_paid_yet: 'Not paid yet',
	inv_sent_on: 'Sent on {{when}} to {{to}}',
	inv_sent_again_on: 'Sent again on {{when}} to {{to}}',
	inv_send_done: 'Tax invoice {{number}} was sent to the buyer.',
	ord_problem_invoice_send_already_today: 'Already sent today.',
	ord_action_failed: 'That didn’t work.',
};

async function setup(listed: OrderTaxInvoice, credit: object[] = []) {
	const notifier = { showError: vi.fn(), showSuccess: vi.fn() };
	const orders = { sendTaxInvoice: vi.fn((_order: string, _invoice: string) => of<unknown>({})) };
	const queries = new QueryClient();
	const readAgain = vi.spyOn(queries, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderInvoicesCard,
			TranslocoTestingModule.forRoot({
				langs: { en: words },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(queries),
			{ provide: InvoicesGateway, useValue: { forOrder: () => of([listed]) } },
			{ provide: OrdersGateway, useValue: orders },
			{
				provide: LocationsGateway,
				useValue: { chip: () => of({ current: null, choices: [], lookOnly: [], maySeeAll: true }) },
			},
			{ provide: AuthStore, useValue: { permissions: signal(['order.index', 'order.send']) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	const fixture = TestBed.createComponent(OrderInvoicesCard);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.componentRef.setInput('credit', credit);
	const card = fixture.componentInstance;
	fixture.detectChanges();
	await vi.waitFor(() => expect(card.invoices.data()).toHaveLength(1));
	fixture.detectChanges();
	const page = fixture.nativeElement as HTMLElement;
	const text = (id: string) => page.querySelector(`#${id}`)?.textContent?.replace(/\s+/g, ' ').trim();
	return { fixture, card, notifier, orders, readAgain, page, text };
}

describe('when the invoice was sent to its buyer', () => {
	it('says the first time and the last time again, with the address each went to, and no payment reminder', async () => {
		const { text, card } = await setup({
			...invoice,
			reminders: [
				mail('m1', 'first', '2026-11-23T10:00:00.000Z'),
				mail('m2', 'before', '2026-12-10T04:00:00.000Z'),
				mail('m3', 'again', '2026-12-12T10:00:00.000Z', 'old@rang-mahal.test'),
				mail('m4', 'again', '2026-12-20T10:00:00.000Z', 'new@rang-mahal.test'),
			],
		} as unknown as OrderTaxInvoice);
		expect(text('inv_sent_ti_1')).toBe(
			`Sent on ${shortDateTime('2026-11-23T10:00:00.000Z')} to accounts@rang-mahal.test`,
		);
		expect(text('inv_sent_again_ti_1')).toBe(
			`Sent again on ${shortDateTime('2026-12-20T10:00:00.000Z')} to new@rang-mahal.test`,
		);
		// A record kept without its address still counts as sent.
		const unnamed = { ...invoice, reminders: [mail('m5', 'first', '2026-11-23T10:00:00.000Z', null)] };
		expect(card.sends(unnamed as never)).toEqual([
			{ key: 'm5', again: false, at: '2026-11-23T10:00:00.000Z', to: '' },
		]);
		expect(card.sends(invoice)).toEqual([]);
	});
});

describe('an invoice on credit (picture 18)', () => {
	it('names the day its money is due while something is, and nothing for another invoice or once it is paid', async () => {
		const due = await setup(invoice, [{ invoiceId: 'ti_1', dueOn: '2026-12-23', dueINR: 4_600 }]);
		expect(due.text('inv_unpaid_ti_1')).toBe('Not paid yet');
		expect(due.text('inv_line_ti_1')).toContain('payment due by 23 Dec 2026');
		const paid = await setup(invoice, [{ invoiceId: 'ti_1', dueOn: '2026-12-23', dueINR: 0 }]);
		expect([paid.text('inv_unpaid_ti_1'), paid.text('inv_line_ti_1')?.includes('due')]).toEqual([undefined, false]);
		const other = await setup(invoice, [{ invoiceId: 'ti_2', dueOn: '2026-12-23', dueINR: 900 }]);
		expect(other.card.creditOf(invoice)).toBeNull();
	});
});

describe('Send tax invoice', () => {
	it('sends it once however often it is pressed, says so, and reads the order again', async () => {
		const { page, orders, notifier, readAgain, card } = await setup(invoice);
		const answer = new Subject<unknown>();
		orders.sendTaxInvoice.mockReturnValueOnce(answer);
		const button = page.querySelector<HTMLButtonElement>('#inv_send_ti_1');
		button?.click();
		await card.send(invoice);
		expect(orders.sendTaxInvoice.mock.calls).toEqual([['ord_1', 'ti_1']]);
		expect(card.busy()).toBe('ti_1:send');
		answer.next({});
		answer.complete();
		await vi.waitFor(() => expect(card.busy()).toBeNull());
		expect(notifier.showSuccess).toHaveBeenCalledWith('Tax invoice TI/26-27/000001 was sent to the buyer.');
		expect(readAgain).toHaveBeenCalledWith({ queryKey: [...ORDERS_KEY] });
	});

	it('says why it did not go, in its own words or in general ones, and reads the order again either way', async () => {
		const { card, orders, notifier, readAgain } = await setup(invoice);
		orders.sendTaxInvoice.mockReturnValueOnce(
			throwError(() => ({ error: { error: { issues: [{ code: 'invoice_send_already_today' }] } } })),
		);
		await card.send(invoice);
		expect(notifier.showError).toHaveBeenLastCalledWith('Already sent today.');
		orders.sendTaxInvoice.mockReturnValueOnce(throwError(() => new Error('down')));
		await card.send(invoice);
		expect(notifier.showError).toHaveBeenLastCalledWith('That didn’t work.');
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		expect([readAgain.mock.calls.length, card.busy()]).toEqual([2, null]);
	});
});
