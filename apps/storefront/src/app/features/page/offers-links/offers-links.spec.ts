import { PLATFORM_ID } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { OffersGateway } from '@core/consent/offers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { noAnswer } from '@shared/util/lost-calls.testing';

import { OffersLinks } from './offers-links';

const refused = (code: string) => throwError(() => ({ error: { error: { code: 'bad_request', issues: [{ code }] } } }));
const link = (state: 'choose' | 'confirm' | 'already_off', channel: 'email' | 'sms' = 'email') => ({
	state,
	channel,
	maskedAddress: 'r••••n@example.com',
	guest: false,
});
const COUPON = {
	code: 'WELCOME5',
	kind: 'percentOff' as const,
	value: 5,
	capINR: 500,
	minOrderINR: 0,
	firstOrderOnly: true,
	validUntil: '2027-01-31T18:29:59.000Z',
};

interface Options {
	query?: Record<string, string>;
	platform?: string;
	gateway?: Partial<Record<keyof OffersGateway, (...args: never[]) => unknown>>;
}

async function render(options: Options = {}) {
	const gateway = {
		readLink: vi.fn((_token: string) => of<unknown>(link('choose'))),
		stop: vi.fn((_body: unknown) => of<unknown>({ stopped: ['email', 'sms'], undoToken: 'undo-1' })),
		undo: vi.fn((_body: unknown) => of<unknown>({ restored: ['email', 'sms'] })),
		resume: vi.fn((_body: unknown) => of<unknown>({ restored: ['email'] })),
		confirmNewsletter: vi.fn((_token: string) =>
			of<unknown>({ status: 'confirmed', maskedEmail: 'r••••n@example.com', coupon: COUPON, couponEnded: false }),
		),
	};
	// The calls a test replaces are plain functions; the others keep their mock records.
	Object.assign(gateway, options.gateway);
	const query = options.query ?? { stop: 'stop-link' };
	const notifications = { showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: OffersGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifications },
			{ provide: PLATFORM_ID, useValue: options.platform ?? 'browser' },
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { queryParamMap: { get: (key: string) => query[key] ?? null } } },
			},
			{
				provide: TranslocoService,
				useValue: {
					selectTranslate: (key: string) => of(key),
					getActiveLang: () => 'bn',
					translate: (key: string, params?: Record<string, unknown>) =>
						`${key}${params ? JSON.stringify(params) : ''}`,
				},
			},
		],
	});
	TestBed.overrideComponent(OffersLinks, { set: { imports: [], template: '' } });
	const page = TestBed.createComponent(OffersLinks).componentInstance;
	await new Promise((resolve) => setTimeout(resolve, 0));
	return { page, gateway, notifications };
}

describe('the offers page, opening', () => {
	it('reads nothing from the server render: the link is read after the page opens', async () => {
		const { page, gateway } = await render({ platform: 'server' });
		expect(page.view()).toEqual({ kind: 'loading' });
		expect(gateway.readLink).not.toHaveBeenCalled();
	});

	it('reads the stop link, which changes nothing', async () => {
		const { page, gateway } = await render();
		expect(gateway.readLink).toHaveBeenCalledWith('stop-link');
		expect(page.view()).toEqual({ kind: 'stop', link: link('choose') });
		expect(gateway.stop).not.toHaveBeenCalled();
	});

	it('says a link that no longer works, or too many tries, with no newsletter box', async () => {
		const broken = await render({ gateway: { readLink: () => refused('offers_link_invalid') } });
		expect(broken.page.view()).toEqual({ kind: 'problem', words: 'ofr_link_no_longer_works', newsletter: false });
		const limited = await render({ gateway: { readLink: () => refused('rate_limited') } });
		expect(limited.page.view()).toEqual({ kind: 'problem', words: 'ofr_try_later', newsletter: false });
		const bare = await render({ query: {} });
		expect(bare.page.view()).toEqual({ kind: 'problem', words: 'ofr_link_no_longer_works', newsletter: false });
		expect(bare.gateway.readLink).not.toHaveBeenCalled();
	});
});

describe('when no answer comes', () => {
	const cut = () => throwError(() => noAnswer());

	it('a link that couldn’t be read isn’t called one that no longer works', async () => {
		const asked = { kind: 'problem', words: 'no_answer_again', newsletter: false };
		expect((await render({ gateway: { readLink: cut } })).page.view()).toEqual(asked);
		const confirming = await render({ query: { confirm: 'list' }, gateway: { confirmNewsletter: cut } });
		expect(confirming.page.view()).toEqual(asked);
	});

	it('Confirm keeps the card, the choice and the key, so the next press stops the same once', async () => {
		const answers = [cut(), of({ stopped: ['email', 'sms'], undoToken: 'undo-1' })];
		const stop = vi.fn((_body: unknown) => answers.shift());
		const { page, notifications } = await render({ gateway: { stop } });
		page.scope.set('all');
		await page.confirmStop();
		expect(notifications.showError).toHaveBeenCalledExactlyOnceWith('no_answer_again');
		expect([page.view().kind, page.scope(), page.busy()]).toEqual(['stop', 'all', false]);
		await page.confirmStop();
		expect(page.view().kind).toBe('done');
		expect(stop.mock.calls[1]).toEqual(stop.mock.calls[0]);
	});

	it('Undo keeps its card too', async () => {
		const { page, notifications } = await render({ gateway: { undo: cut } });
		await page.confirmStop();
		await page.restore();
		expect(notifications.showError).toHaveBeenCalledExactlyOnceWith('no_answer_again');
		expect([page.view().kind, page.busy()]).toEqual(['done', false]);
	});
});

describe('the stop page', () => {
	it('stops all offers when that is chosen, with a request key and the page’s language, then shows Undo', async () => {
		const { page, gateway } = await render();
		page.scope.set('all');
		await page.confirmStop();
		expect(gateway.stop.mock.lastCall?.[0]).toMatchObject({ token: 'stop-link', scope: 'all', locale: 'bn' });
		expect((gateway.stop.mock.lastCall?.[0] as { requestKey: string }).requestKey).toMatch(/^[0-9a-f-]{36}$/);
		expect(page.view()).toEqual({ kind: 'done', stopped: ['email', 'sms'], undoToken: 'undo-1' });
	});

	it('stops only the link’s channel when there is no choice', async () => {
		const { page, gateway } = await render({ gateway: { readLink: () => of(link('confirm', 'sms')) } });
		page.scope.set('all');
		await page.confirmStop();
		expect(gateway.stop.mock.lastCall?.[0]).toMatchObject({ scope: 'channel' });
	});

	it('does nothing twice at once, or before the link is read', async () => {
		const loading = await render({ platform: 'server' });
		await loading.page.confirmStop();
		await loading.page.restore();
		expect(loading.gateway.stop).not.toHaveBeenCalled();
		expect(loading.gateway.undo).not.toHaveBeenCalled();
		const busy = await render();
		busy.page.busy.set(true);
		await busy.page.confirmStop();
		await busy.page.restore();
		expect(busy.gateway.stop).not.toHaveBeenCalled();
		expect(busy.gateway.resume).not.toHaveBeenCalled();
	});

	it('says a refused Confirm', async () => {
		const { page } = await render({ gateway: { stop: () => refused('offers_link_invalid') } });
		await page.confirmStop();
		expect(page.view()).toEqual({ kind: 'problem', words: 'ofr_link_no_longer_works', newsletter: false });
		expect(page.busy()).toBe(false);
	});

	it('says that the link did nothing when it is refused for a reason the page has no words for', async () => {
		const { page } = await render({ gateway: { readLink: () => refused('some_newer_reason') } });
		expect(page.view()).toEqual({ kind: 'problem', words: 'ofr_link_no_longer_works', newsletter: false });
	});

	it('Undo turns back on exactly what the stop turned off', async () => {
		const { page, gateway } = await render();
		await page.confirmStop();
		await page.restore();
		expect(gateway.undo.mock.lastCall?.[0]).toMatchObject({ undoToken: 'undo-1', locale: 'bn' });
		expect(page.view()).toEqual({ kind: 'restored', restored: ['email', 'sms'] });
	});

	it('sends an empty Undo when the stop gave none, and says when there is nothing left to undo', async () => {
		const { page, gateway } = await render({
			gateway: {
				stop: () => of({ stopped: ['email'], undoToken: null }),
				undo: () => refused('offers_undo_stale'),
			},
		});
		await page.confirmStop();
		await page.restore();
		expect(page.view()).toEqual({ kind: 'problem', words: 'ofr_undo_stale', newsletter: false });
		expect(gateway.resume).not.toHaveBeenCalled();
	});

	it('turns a channel back on from a link whose channel is already off', async () => {
		const { page, gateway } = await render({ gateway: { readLink: () => of(link('already_off')) } });
		await page.restore();
		expect(gateway.resume.mock.lastCall?.[0]).toMatchObject({ token: 'stop-link', locale: 'bn' });
		expect(page.view()).toEqual({ kind: 'restored', restored: ['email'] });
	});
});

describe('the newsletter confirmation page', () => {
	it('confirms the guest and reads the welcome coupon', async () => {
		const { page, gateway } = await render({ query: { confirm: 'confirm-link' } });
		expect(gateway.confirmNewsletter).toHaveBeenCalledWith('confirm-link');
		expect(gateway.readLink).not.toHaveBeenCalled();
		const view = page.view();
		expect(view.kind).toBe('confirmed');
		if (view.kind !== 'confirmed') return;
		const lines = page.couponLines(view.result);
		expect(lines?.gives).toContain('ofr_wc_percent_first');
		expect(lines?.gives).toContain('₹500');
		expect(lines?.until).toContain('2027');
	});

	it('has no coupon lines when no welcome coupon is offered', async () => {
		const { page } = await render({ query: { confirm: 'c' } });
		expect(page.couponLines({ status: 'already', maskedEmail: 'x', coupon: null, couponEnded: true })).toBeNull();
	});

	it('offers the newsletter box again for a run-out or broken link', async () => {
		const expired = await render({
			query: { confirm: 'c' },
			gateway: { confirmNewsletter: () => refused('newsletter_link_expired') },
		});
		expect(expired.page.view()).toEqual({ kind: 'problem', words: 'ofr_link_run_out', newsletter: true });
		const broken = await render({
			query: { confirm: 'c' },
			gateway: { confirmNewsletter: () => refused('newsletter_link_invalid') },
		});
		expect(broken.page.view()).toEqual({ kind: 'problem', words: 'ofr_link_no_longer_works', newsletter: true });
	});
});

describe('the offers page’s words', () => {
	it('names the channel, the choice and what stopped or is back on', async () => {
		const { page } = await render({ platform: 'server' });
		expect(page.channelTitle('email')).toBe('ofr_by_email');
		expect(page.channelTitle('sms')).toBe('ofr_by_sms');
		expect(page.stopWords('sms', true)).toBe('ofr_stop_sms_only');
		expect(page.stopWords('email', false)).toBe('ofr_stop_email');
		expect(page.channelsWords('ofr_done', ['sms'])).toBe('ofr_done_sms');
		expect(page.channelsWords('ofr_back_on', ['email', 'sms'])).toBe('ofr_back_on_all');
		expect(page.channelsWords('ofr_done', [])).toBe('ofr_done_email');
	});

	it('copies the coupon code', async () => {
		const writeText = vi.fn(async () => undefined);
		vi.stubGlobal('navigator', { clipboard: { writeText } });
		const { page } = await render({ platform: 'server' });
		page.copyCode('WELCOME5');
		expect(writeText).toHaveBeenCalledWith('WELCOME5');
		vi.unstubAllGlobals();
	});
});
