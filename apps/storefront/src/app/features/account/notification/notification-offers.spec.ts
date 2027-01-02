import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OffersGateway } from '@core/consent/offers.gateway';

import { Notification } from './notification';

vi.mock('@data-access/queries/notification.queries', () => ({
	injectNotificationsQuery: () => ({ data: signal(undefined) }),
}));

const OFFERS = {
	email: { on: true, address: 'riya.sen@example.test', since: '2026-12-22T06:00:00.000Z', source: 'signup' },
	sms: { on: false, address: '+919830012345', since: '2026-12-23T04:00:00.000Z', source: 'sms_link' },
};
const refused = (code: string) => throwError(() => ({ error: { error: { code: 'bad_request', issues: [{ code }] } } }));

async function render(options: { platform?: string; read?: () => unknown; set?: () => unknown } = {}) {
	const gateway = {
		accountOffers: vi.fn(options.read ?? (() => of<unknown>(OFFERS))),
		setAccountOffer: vi.fn(
			options.set ??
				(({ channel, on }: { channel: 'email' | 'sms'; on: boolean }, _locale?: string) =>
					of<unknown>({ ...OFFERS, [channel]: { ...OFFERS[channel], on } })),
		),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: OffersGateway, useValue: gateway },
			{ provide: PLATFORM_ID, useValue: options.platform ?? 'browser' },
			{ provide: TranslocoService, useValue: { getActiveLang: () => 'en' } },
		],
	});
	TestBed.overrideComponent(Notification, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(Notification).componentInstance;
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { page, gateway };
}

const input = (checked: boolean) => ({ checked }) as HTMLInputElement;

describe('Account › Notifications: offers by email and SMS', () => {
	it('reads nothing from the server render', async () => {
		const { page, gateway } = await render({ platform: 'server' });
		expect(gateway.accountOffers).not.toHaveBeenCalled();
		expect(page.rows()).toEqual([]);
	});

	it('shows one row per channel: where it goes, since when, where it was last set, and the switch with the consent words', async () => {
		const { page } = await render();
		expect(page.rows()).toEqual([
			{
				channel: 'email',
				title: 'ofr_by_email',
				label: 'ofr_account_email',
				line: { key: 'ofr_row_on', params: { address: 'riya.sen@example.test', date: '22 Dec 2026' } },
				how: 'ofr_how_signup',
				on: true,
				disabled: false,
			},
			{
				channel: 'sms',
				title: 'ofr_by_sms',
				label: 'ofr_account_sms',
				line: { key: 'ofr_row_off_since', params: { address: '+919830012345', date: '23 Dec 2026' } },
				how: 'ofr_how_sms_link',
				on: false,
				disabled: false,
			},
		]);
	});

	it('says "off" with no date before any change, and offers nothing to turn on without an address', async () => {
		const { page } = await render({
			read: () =>
				of({
					email: { on: false, address: 'a@b.co', since: null, source: null },
					sms: { on: false, address: null, since: null, source: null },
				}),
		});
		const [email, sms] = page.rows();
		expect(email?.line.key).toBe('ofr_row_off');
		expect(sms?.line.key).toBe('ofr_row_no_sms');
		expect(sms?.disabled).toBe(true);
		expect([email?.how, sms?.how]).toEqual([null, null]);
	});

	it('ends the line at the date when there are no words for the place, and names the address a change was about', async () => {
		const since = '2026-12-23T04:00:00.000Z';
		const { page } = await render({
			read: () =>
				of({
					email: { on: false, address: 'a@b.co', since, source: 'contact_change' },
					sms: { on: false, address: '+919830012345', since, source: 'account_closed' },
				}),
		});
		expect(page.rows().map((row) => row.how)).toEqual(['ofr_how_contact_change_email', null]);
		page.offers.set({
			email: { on: true, address: 'a@b.co', since, source: null },
			sms: { on: false, address: null, since, source: 'contact_change' },
		});
		expect(page.rows().map((row) => row.how)).toEqual([null, null]);
	});

	it('says when the switches cannot be read', async () => {
		const { page } = await render({ read: () => throwError(() => new Error('offline')) });
		expect(page.refusal()).toBe('something_went_wrong_please_try_again');
	});

	it('saves a switch at once, in the page’s language, and says "Saved"', async () => {
		const { page, gateway } = await render();
		await page.toggle('sms', input(true));
		expect(gateway.setAccountOffer.mock.lastCall?.[0]).toMatchObject({
			channel: 'sms',
			on: true,
			address: '+919830012345',
		});
		expect(gateway.setAccountOffer.mock.lastCall?.[1]).toBe('en');
		expect(page.saved()).toBe('ofr_saved_sms_on');
		expect(page.rows()[1]?.on).toBe(true);
		expect(page.busy()).toBe(false);
		await page.toggle('email', input(false));
		expect(page.saved()).toBe('ofr_saved_email_off');
	});

	it('shows the switch of the new address, off, when the account’s was changed since, and never says "Saved"', async () => {
		const sms = {
			on: false,
			address: '+919830099999',
			since: '2026-12-24T04:00:00.000Z',
			source: 'contact_change',
		};
		const { page } = await render({ set: () => of({ ...OFFERS, sms }) });
		const box = input(true);
		await page.toggle('sms', box);
		expect(box.checked).toBe(false);
		expect([page.saved(), page.refusal()]).toEqual([null, null]);
		expect(page.rows()[1]).toMatchObject({
			line: { key: 'ofr_row_off_since', params: { address: '+919830099999', date: '24 Dec 2026' } },
			how: 'ofr_how_contact_change_sms',
			on: false,
		});
	});

	it('names no address while the rows are not read', async () => {
		const { page, gateway } = await render({ read: () => throwError(() => new Error('offline')) });
		await page.toggle('email', input(true));
		expect(gateway.setAccountOffer.mock.lastCall?.[0]).toMatchObject({ channel: 'email', address: undefined });
	});

	it('puts the switch back and says why when the change is refused', async () => {
		const { page } = await render({ set: () => refused('offers_no_address') });
		const box = input(true);
		await page.toggle('email', box);
		expect(box.checked).toBe(false);
		expect(page.refusal()).toBe('ofr_row_no_email');
		expect(page.saved()).toBeNull();
	});

	it('ignores a second press while one change is saving', async () => {
		const { page, gateway } = await render();
		page.busy.set(true);
		const box = input(true);
		await page.toggle('sms', box);
		expect(box.checked).toBe(false);
		expect(gateway.setAccountOffer).not.toHaveBeenCalled();
	});
});
