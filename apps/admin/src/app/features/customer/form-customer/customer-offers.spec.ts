import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { refusedStep } from '@core/accounts/refused-screen.testing';
import {
	CUSTOMER_OFFERS_KEY,
	CustomerOffersGateway,
	injectCustomerOffersQuery,
} from '@core/admin-customers/customer-offers.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { CustomerOffers, offerHistoryRow, offerSwitchCards, offerSwitchLine } from './customer-offers';
import { CustomerOffersStopPopup } from './customer-offers-stop-popup';

import type { AdminCustomerOffersResponse, AdminOfferSwitchView, MarketingConsentEvent } from '@saha-textile/contracts';

/** Consent brief (approved 23 Dec 2026): the customer's Offers tab and "Stop at the customer's request". */

interface Options {
	queryKey: unknown[];
	queryFn: () => Promise<unknown>;
	placeholderData: (previous: unknown) => unknown;
}
const h = vi.hoisted(() => ({
	build: null as null | (() => Options),
	data: null as null | { set: (v: unknown) => void },
}));
vi.mock('@tanstack/angular-query-experimental', async (original) => {
	const { signal } = await import('@angular/core');
	const data = signal<unknown>(undefined);
	h.data = data;
	return {
		...(await original<object>()),
		injectQuery: (build: () => Options) => {
			h.build = build;
			return { data };
		},
	};
});

const t = (key: string, params?: Record<string, string>) =>
	params ? `${key}(${Object.values(params).join('|')})` : key;

const view = (change: Partial<AdminOfferSwitchView> = {}): AdminOfferSwitchView => ({
	state: 'on',
	address: 'riya.sen@example.com',
	since: '2026-12-22T05:35:00.000Z',
	source: 'signup',
	...change,
});

const event = (change: Partial<MarketingConsentEvent> = {}): MarketingConsentEvent => ({
	id: 'mce_1',
	consentId: 'mc_1',
	channels: ['email', 'sms'],
	action: 'on',
	source: 'signup',
	destinations: { email: 'riya.sen@example.com', sms: '+919830012345' },
	wording: { key: 'offers_box', date: '2026-12-22', locale: 'en', text: 'Send me offers by email and SMS.' },
	ipHash: null,
	userAgentHash: null,
	admin: null,
	requestKey: null,
	at: '2026-12-22T05:35:00.000Z',
	...change,
});

const offers = (change: Partial<AdminCustomerOffersResponse> = {}): AdminCustomerOffersResponse => ({
	email: view(),
	sms: view({ state: 'off', address: '+919830012345', since: '2026-12-23T13:10:00.000Z', source: 'account' }),
	history: [event({ id: 'mce_2', channels: ['sms'], action: 'off', source: 'account', wording: null }), event()],
	total: 2,
	...change,
});

describe('the Offers tab in words', () => {
	it('says where each switch goes, since when and how', () => {
		expect(offerSwitchLine('email', view(), t)).toMatch(
			/^riya\.sen@example\.com · cofr_since\(22 Dec 2026\|cofr_how_on_signup\)$/,
		);
		expect(offerSwitchLine('sms', view({ state: 'off', address: '+919830012345', source: 'account' }), t)).toMatch(
			/^\+91 98300 12345 · cofr_since\(.*\|cofr_how_off_account\)$/,
		);
		// A state with no words for that source, or no source, says only since when.
		expect(offerSwitchLine('email', view({ source: 'admin' }), t)).toMatch(/cofr_since_only\(22 Dec 2026\)$/);
		expect(offerSwitchLine('email', view({ source: null }), t)).toMatch(/cofr_since_only/);
		expect(offerSwitchLine('email', view({ address: null, since: null, source: null }), t)).toBe(
			'cofr_no_email · cofr_never_on',
		);
		expect(offerSwitchLine('sms', view({ address: null, since: null }), t)).toBe('cofr_no_mobile · cofr_never_on');
		expect(offerSwitchLine('email', view({ state: 'waiting', source: 'newsletter_box' }), t)).toContain(
			'cofr_how_waiting_newsletter_box',
		);
	});

	it('draws both cards, with Stop only where offers are on', () => {
		const cards = offerSwitchCards(offers({ email: view({ state: 'waiting', source: 'newsletter_box' }) }), t);
		expect(cards.map((card) => [card.channel, card.title, card.pill, card.canStop])).toEqual([
			['email', 'cofr_title_email', { kind: 'pending', label: 'cofr_state_waiting' }, false],
			['sms', 'cofr_title_sms', { kind: 'danger', label: 'cofr_state_off' }, false],
		]);
		expect(offerSwitchCards(offers(), t)[0]).toMatchObject({ pill: { kind: 'approved' }, canStop: true });
	});

	it('draws each history row: channels, change, where, the words shown and by whom', () => {
		const signup = offerHistoryRow(event(), 'Riya <Sen>', t);
		expect(signup).toMatchObject({
			id: 'mce_1',
			channel: 'cofr_channel_both',
			change: '<div class="status-approved"><span>cofr_state_on</span></div>',
			where: 'cofr_where_signup',
			by: 'Riya &lt;Sen&gt;',
		});
		expect(signup.when).toMatch(/^22 Dec 2026, 11:05/);
		expect(signup.wording).toBe(
			'<div class="text-start">cofr_wording(Send me offers by email and SMS.|22 Dec 2026)</div>',
		);
		const stopped = offerHistoryRow(
			event({
				channels: ['sms'],
				action: 'off',
				source: 'admin',
				wording: null,
				admin: { staffId: 'adm_1', staffName: 'Manager', how: 'phone', note: 'Called on <24 Dec>' },
			}),
			'Riya',
			t,
		);
		expect(stopped).toMatchObject({
			channel: 'sms',
			change: '<div class="status-danger"><span>cofr_state_off</span></div>',
			where: 'cofr_where_admin(cofr_asked_phone)<small class="d-block text-muted">Called on &lt;24 Dec&gt;</small>',
			wording: '',
			by: 'Manager',
		});
		expect(
			offerHistoryRow(
				event({ admin: { staffId: 'adm_1', staffName: 'Manager', how: 'letter', note: null } }),
				'',
				t,
			).where,
		).toBe('cofr_where_admin(cofr_asked_letter)');
		expect(offerHistoryRow(event({ source: 'contact_change', action: 'off' }), 'Riya', t).by).toBe(
			'cofr_by_automatic',
		);
		expect(offerHistoryRow(event({ channels: ['email'], action: 'waiting' }), '', t)).toMatchObject({
			channel: 'email',
			by: 'cofr_by_customer',
		});
	});
});

function tab() {
	const close = { then: vi.fn() };
	const start = vi.fn();
	const modal = { open: vi.fn(() => ({ componentInstance: { start }, result: close })) };
	const notifier = { showSuccess: vi.fn() };
	const queryClient = { invalidateQueries: vi.fn(async () => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbModal, useValue: modal },
			{ provide: NotificationService, useValue: notifier },
			{ provide: QueryClient, useValue: queryClient },
			{ provide: TranslocoService, useValue: { translate: t } },
			{ provide: CustomerOffersGateway, useValue: { view: vi.fn(() => of(offers())) } },
		],
	});
	TestBed.overrideComponent(CustomerOffers, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(CustomerOffers);
	fixture.componentRef.setInput('customerId', 'cus_1');
	fixture.componentRef.setInput('customerName', 'Riya Sen');
	fixture.detectChanges();
	return { c: fixture.componentInstance, modal, start, close, notifier, queryClient };
}

describe('the Offers tab', () => {
	it('shows nothing until the offers arrive, then both cards and the history', () => {
		h.data?.set(undefined);
		const { c } = tab();
		expect(c.cards()).toEqual([]);
		expect(c.historyTable()).toMatchObject({ data: [], total: 0 });
		expect(c.historyTable().columns.map((column) => column.title)).toEqual([
			'cofr_col_when',
			'cofr_col_channel',
			'cofr_col_change',
			'cofr_col_where',
			'cofr_col_wording',
			'cofr_col_by',
		]);
		h.data?.set(offers());
		expect(c.cards()).toHaveLength(2);
		expect(c.historyTable().data.map((row) => [row.channel, row.by])).toEqual([
			['sms', 'Riya Sen'],
			['cofr_channel_both', 'Riya Sen'],
		]);
		expect(c.historyTable().total).toBe(2);
	});

	it('asks for the page the history table is on', () => {
		const { c } = tab();
		expect(h.build?.().queryKey).toEqual([...CUSTOMER_OFFERS_KEY, 'cus_1', { page: 1, pageSize: 30 }]);
		c.onHistoryChange({ page: 2, paginate: 30, search: 'ignored' });
		expect(h.build?.().queryKey).toEqual([...CUSTOMER_OFFERS_KEY, 'cus_1', { page: 2, pageSize: 30 }]);
		c.onHistoryChange();
		expect(h.build?.().queryKey.at(-1)).toEqual({ page: 1, pageSize: 30 });
	});

	it('opens the stop dialog from a card, and refreshes the tab after a stop', async () => {
		h.data?.set(undefined);
		const { c, modal, start, close, notifier, queryClient } = tab();
		c.openStop('email');
		expect(modal.open).not.toHaveBeenCalled();
		h.data?.set(offers());
		c.openStop('email');
		expect(modal.open).toHaveBeenCalledWith(CustomerOffersStopPopup, expect.objectContaining({ centered: true }));
		expect(start).toHaveBeenCalledWith({
			customerId: 'cus_1',
			customerName: 'Riya Sen',
			email: offers().email,
			sms: offers().sms,
			channel: 'email',
		});
		const [done, dismissed] = close.then.mock.calls[0] as [() => void, () => unknown];
		expect(dismissed()).toBeUndefined();
		expect(notifier.showSuccess).not.toHaveBeenCalled();
		done();
		expect(notifier.showSuccess).toHaveBeenCalledWith('cofr_stopped');
		expect(queryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: [...CUSTOMER_OFFERS_KEY, 'cus_1'] });
	});
});

function popup(fail: unknown = null) {
	const close = vi.fn();
	const stop = vi.fn((..._args: [string, Record<string, unknown>]) => (fail ? throwError(() => fail) : of(offers())));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [CustomerOffersStopPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: CustomerOffersGateway, useValue: { stop } },
		],
	});
	const fixture = TestBed.createComponent(CustomerOffersStopPopup);
	fixture.detectChanges();
	return { p: fixture.componentInstance, fixture, close, stop };
}

const start = (channel: 'email' | 'sms' = 'email', sms: AdminOfferSwitchView['state'] = 'off') => ({
	customerId: 'cus_1',
	customerName: 'Riya Sen',
	email: view(),
	sms: view({ state: sms }),
	channel,
});

describe('Stop at the customer’s request', () => {
	it('ticks the card’s own offer; one not on cannot be ticked', () => {
		const { p, fixture } = popup();
		p.start(start());
		fixture.detectChanges();
		expect(p.choices()).toEqual([
			{ channel: 'email', on: true, suffix: null, ticked: true },
			{ channel: 'sms', on: false, suffix: 'cofr_already_off', ticked: false },
		]);
		const boxes = fixture.nativeElement.querySelectorAll('input[type=checkbox]') as NodeListOf<HTMLInputElement>;
		expect([boxes[0]?.disabled, boxes[1]?.disabled]).toEqual([false, true]);
		p.start(start('sms', 'waiting'));
		expect(p.choices()[1]).toMatchObject({ suffix: 'cofr_not_confirmed', ticked: false });
		expect(p.picked()).toEqual([]);
		expect(p.canStop()).toBe(false);
		p.start(start('sms', 'on'));
		expect(p.picked()).toEqual(['sms']);
		p.tick('email', true);
		expect(p.picked()).toEqual(['email', 'sms']);
	});

	it('saves one row with how the customer asked and the note, and closes with the new view', async () => {
		const { p, fixture, stop, close } = popup();
		p.start(start());
		await p.stop();
		expect(stop.mock.calls[0]?.[1]).not.toHaveProperty('note');
		p.setHow('store');
		p.note.set('  Called the shop on 24 Dec ');
		fixture.detectChanges();
		await p.stop();
		expect(stop).toHaveBeenLastCalledWith('cus_1', {
			channels: ['email'],
			how: 'store',
			note: 'Called the shop on 24 Dec',
			requestKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
		});
		// One key per opening: a second press sends the same key.
		expect(stop.mock.calls[0]?.[1]['requestKey']).toBe(stop.mock.calls[1]?.[1]['requestKey']);
		expect(close).toHaveBeenCalledWith(offers());
		p.tick('email', false);
		await p.stop();
		expect(stop).toHaveBeenCalledTimes(2);
	});

	it('shows a refusal in the dialog', async () => {
		const { p, fixture, close } = popup(refusedStep('customer_not_found'));
		const said = speak('bn')['refused_customer_not_found'];
		p.start(start());
		await p.stop();
		fixture.detectChanges();
		expect(p.error()).toBe(said);
		expect(p.busy()).toBe(false);
		expect(close).not.toHaveBeenCalled();
		expect(fixture.nativeElement.textContent).toContain(said);
	});
});

describe('the customer offers gateway', () => {
	it('reads the tab and posts a stop', async () => {
		const http = { get: vi.fn(() => of(offers())), post: vi.fn(() => of(offers())) };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: HttpClient, useValue: http }] });
		const gateway = TestBed.inject(CustomerOffersGateway);
		gateway.view('cus 1', { page: 2, pageSize: 30 }).subscribe();
		expect(String((http.get.mock.calls[0] as unknown[])[0])).toMatch(/\/admin\/customers\/cus%201\/offers$/);
		gateway.stop('cus 1', { channels: ['email'], how: 'phone' }).subscribe();
		expect(String((http.post.mock.calls[0] as unknown[])[0])).toMatch(/\/admin\/customers\/cus%201\/offers\/stop$/);
		const options = TestBed.runInInjectionContext(() => {
			injectCustomerOffersQuery(
				() => 'cus_1',
				() => ({ page: 1 }),
			);
			return h.build?.();
		});
		expect(options?.queryKey).toEqual([...CUSTOMER_OFFERS_KEY, 'cus_1', { page: 1 }]);
		await expect(options?.queryFn()).resolves.toEqual(offers());
		expect(options?.placeholderData('previous')).toBe('previous');
	});
});
