import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { CONTACT_MAX } from '@saha-textile/contracts/values';
import { NEVER } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ACTIVE_LOCALE } from '@core/i18n/active-locale';
import { LocaleSeo } from '@core/i18n/locale-seo';
import { SiteConfigStore } from '@core/state/site-config.store';
import { ContactMessageService } from '@data-access/services/contact-message.service';
import { NotificationService } from '@data-access/services/notification.service';
import { Breadcrumb } from '@shared/ui/breadcrumb/breadcrumb';

import { ContactUs } from './contact-us';
import bn from '../../../../../public/assets/i18n/bn.json';
import en from '../../../../../public/assets/i18n/en.json';

vi.mock('@data-access/queries/store-location.queries', () => ({
	injectStoreLocationsQuery: () => ({ data: signal([]) }),
}));
vi.mock('@data-access/queries/brand.queries', () => ({ injectBrandQuery: () => ({ data: signal(null) }) }));

const SAID = {
	en: (max: number) => `Use at most ${max} characters.`,
	bn: (max: number) => `সর্বোচ্চ ${max}টি অক্ষর দিন।`,
};

describe.each(['en', 'bn'] as const)('a Contact us message that is too long, in %s', (lang) => {
	const send = vi.fn(() => NEVER);
	beforeEach(() => {
		send.mockClear();
		window.matchMedia = vi.fn(() => ({ matches: false })) as never;
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				ContactUs,
				TranslocoTestingModule.forRoot({
					langs: { en, bn },
					translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
					preloadLangs: true,
				}),
			],
			providers: [
				provideRouter([]),
				{ provide: SiteConfigStore, useValue: { siteConfig: signal(null) } },
				{
					provide: LocaleSeo,
					useValue: {
						applyJsonLd: vi.fn(),
						removeJsonLd: vi.fn(),
						applyDocument: vi.fn(),
						applyBreadcrumbList: vi.fn(),
					},
				},
				{ provide: ContactMessageService, useValue: { send } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), alertSubject: NEVER } },
				{ provide: ACTIVE_LOCALE, useValue: lang },
			],
		});
		TestBed.overrideComponent(ContactUs, {
			remove: { imports: [Breadcrumb] },
			add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
	});

	it('each box says how many characters it takes, until it fits', () => {
		const fixture = TestBed.createComponent(ContactUs);
		fixture.detectChanges();
		const page = fixture.nativeElement as HTMLElement;
		const box = (id: string) => page.querySelector(`#${id}`) as HTMLInputElement;
		const typed = (id: string, text: string) => {
			box(id).value = text;
			box(id).dispatchEvent(new Event('input'));
			fixture.detectChanges();
		};
		const press = () => {
			(page.querySelector('#send_message') as HTMLButtonElement).click();
			fixture.detectChanges();
		};
		const lines = () => [...page.querySelectorAll('.invalid-feedback')].map((line) => line.textContent?.trim());

		const boxes = [
			['fullname', 'name'],
			['phonenumner', 'phone'],
			['subject', 'subject'],
			['message', 'message'],
		] as const;
		press();
		expect(lines()).toHaveLength(4);
		expect(boxes.some(([id]) => box(id).hasAttribute('aria-describedby'))).toBe(false);

		fixture.componentInstance.form.reset();
		typed('email', 'asha@example.test');
		for (const [id, name] of boxes) typed(id, 'a'.repeat(CONTACT_MAX[name] + 1));
		expect(lines()).toEqual([]);
		press();
		expect(lines()).toEqual(boxes.map(([, name]) => SAID[lang](CONTACT_MAX[name])));
		expect(send).not.toHaveBeenCalled();
		for (const [id, name] of boxes) {
			const read = page.querySelector(`#${box(id).getAttribute('aria-describedby')}`);
			expect(read?.textContent?.trim()).toBe(SAID[lang](CONTACT_MAX[name]));
		}

		for (const [id, name] of boxes) typed(id, 'a'.repeat(CONTACT_MAX[name]));
		expect(lines()).toEqual([]);
		expect(boxes.some(([id]) => box(id).hasAttribute('aria-describedby'))).toBe(false);

		// An address longer than any can be is already said to be no email address, and only that.
		typed('email', `${'a'.repeat(CONTACT_MAX.email)}@example.test`);
		press();
		expect(lines()).toEqual([lang === 'en' ? en.invalid_email : bn.invalid_email]);

		typed('email', 'asha@example.test');
		press();
		expect(send).toHaveBeenCalledOnce();
	});
});
