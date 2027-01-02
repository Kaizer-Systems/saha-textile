import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { speak } from '@core/accounts/cash-short.testing';
import { AdminNotificationsGateway } from '@core/admin-notifications/admin-notifications.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { NotificationSettings } from './notification-settings';

/** Settings › Notifications: a channel's switch, refused or taken, and the day its limit starts again. */

const CHANNEL = {
	channel: 'sms',
	category: 'marketing',
	enabled: false,
	planLimit: 500,
	planPeriod: 'month',
	autoDisableAtLimit: true,
};

async function open(toggle: () => unknown) {
	const gateway = {
		providerStatus: vi.fn(() => of({ provider: 'msg91' })),
		listChannels: vi.fn(() => of({ items: [CHANNEL] })),
		listTemplates: vi.fn(() => of({ items: [] })),
		toggleChannel: vi.fn((_change: unknown) => toggle() as never),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AdminNotificationsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, selectTranslation: () => of({}) },
			},
		],
	});
	TestBed.overrideComponent(NotificationSettings, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(NotificationSettings);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	return { page: fixture.componentInstance, gateway, notifier, settle };
}

describe('switching a channel on', () => {
	it('says the limit is used up when that is why, and shows the channel as it is stored', async () => {
		const { page, gateway, notifier, settle } = await open(() =>
			throwError(() => ({ error: { error: { issues: [{ code: 'notification_limit_reached' }] } } })),
		);
		expect(gateway.listChannels).toHaveBeenCalledTimes(1);
		page.toggleEnabled(page.channels()[0] as never, true);
		await settle();
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith('ntpl_limit_reached');
		expect(gateway.listChannels).toHaveBeenCalledTimes(2);
	});

	it('says any other change was not saved', async () => {
		const { page, gateway, notifier, settle } = await open(() => throwError(() => new Error('down')));
		page.setPeriod(page.channels()[0] as never, 'week');
		await settle();
		expect(gateway.toggleChannel).toHaveBeenCalledWith({
			channel: 'sms',
			category: 'marketing',
			planPeriod: 'week',
		});
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith('ntpl_not_saved');
	});

	it('reads the channels again once taken, with nothing to say', async () => {
		const { page, gateway, notifier, settle } = await open(() => of({}));
		page.toggleEnabled(page.channels()[0] as never, true);
		await settle();
		expect(gateway.listChannels).toHaveBeenCalledTimes(2);
		expect(notifier.showError).not.toHaveBeenCalled();
	});
});

/** The page as it is drawn, in one of its languages. */
async function drawn(lang: 'en' | 'bn') {
	const toggleChannel = vi.fn((_change: unknown) => of({}));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [NotificationSettings, TranslocoTestingModule.forRoot({ langs: { en: {}, bn: {} } })],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{
				provide: AdminNotificationsGateway,
				useValue: {
					providerStatus: () => of({ provider: 'msg91' }),
					listChannels: () =>
						of({
							items: [
								{ ...CHANNEL, id: 'sms' },
								{ ...CHANNEL, id: 'whatsapp', channel: 'whatsapp', planPeriod: 'day' },
							],
						}),
					listTemplates: () => of({ items: [] }),
					toggleChannel,
				},
			},
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['setting.index', 'setting.edit']) } },
		],
	});
	speak(lang);
	const fixture = TestBed.createComponent(NotificationSettings);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	const lists = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLSelectElement>('[id^=plan_period_]')];
	return { lists, toggleChannel, settle };
}

describe('how often a channel’s count starts again', () => {
	afterEach(() => setDateLanguage('en'));

	it.each([
		['en', 'Count starts again sms marketing', ['Every day', 'Every Monday', 'Every month']],
		['bn', 'গোনা আবার শুরু sms marketing', ['রোজ', 'প্রতি সোমবার', 'প্রতি মাসে']],
	] as const)(
		'is the browser’s own list, named and filled in %s, and keeps what is picked',
		async (lang, name, words) => {
			const { lists, toggleChannel, settle } = await drawn(lang);
			expect(lists.map((list) => [list.tagName, list.value])).toEqual([
				['SELECT', 'month'],
				['SELECT', 'day'],
			]);
			const [list] = lists as [HTMLSelectElement];
			expect(list.getAttribute('aria-label')).toBe(name);
			expect([...list.options].map((option) => option.text.trim())).toEqual(words);
			list.value = 'week';
			list.dispatchEvent(new Event('change'));
			await settle();
			expect(toggleChannel).toHaveBeenCalledExactlyOnceWith({
				channel: 'sms',
				category: 'marketing',
				planPeriod: 'week',
			});
		},
	);
});

describe('the day a limit starts again', () => {
	it('is India’s day, also between midnight and 05:30', async () => {
		const { page } = await open(() => of({}));
		expect(page.day('2026-11-30T18:30:00.000Z')).toBe(page.day('2026-12-01T10:00:00.000Z'));
		expect(page.day('2026-11-30T18:29:00.000Z')).not.toBe(page.day('2026-12-01T10:00:00.000Z'));
		expect(page.day('2026-12-01T10:00:00.000Z')).toMatch(/^0?1 Dec/);
	});
});

describe('a message’s statuses', () => {
	it('offer "Not used" only while the message has no row on that channel', async () => {
		const { page } = await open(() => of({}));
		expect(page.smsStatusOptions().map((row) => [row.value, !!row.disabled])).toEqual([
			['', false],
			['draft', false],
			['pending_approval', false],
			['approved', false],
			['disabled', false],
		]);
		page.editing.set({ sms: { status: 'approved' } } as never);
		expect(page.smsStatusOptions()[0]).toEqual({ value: '', label: 'ntpl_not_used', disabled: true });
		expect(page.emailStatusOptions()[0]).toEqual({ value: '', label: 'ntpl_not_used' });
	});
});
