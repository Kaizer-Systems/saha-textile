import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { Select2 } from 'ng-select2-component';
import { of, throwError } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { dayLimits, pickDay, refusedDay, saidBy, writeInto } from '@core/date-rules/day-limits.testing';
import { ContentBlocksGateway } from '@core/media/content-blocks.gateway';
import { MediaGateway } from '@core/media/media.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { BannerSlotForm } from './banner-slot-form';
import en from '../../../../../public/assets/i18n/en.json';

/** When a banner shows (date rules, Part 9): picked, from now on, the end after the start. */

const TODAY = '2026-12-26';
const banner = {
	images: { desktop: 'd1', tablet: null, phone: null },
	containsText: false,
	heading: {},
	subheading: {},
	ctaLabel: {},
	alt: {},
	link: null,
	status: 'active',
	// On since 1 November. Its end was once saved to the second.
	startsAt: '2026-10-31T18:30:00.000Z',
	endsAt: '2026-12-31T18:29:59.000Z',
};

async function open(existing: object | null) {
	const gateway = { save: vi.fn((_block: Record<string, unknown>) => of({})) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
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
			dayLimits(TODAY, { first: { on: `${TODAY}T04:30:00.000Z`, why: 'before_now' }, last: null }).provider,
			{ provide: ContentBlocksGateway, useValue: gateway },
			{ provide: MediaGateway, useValue: { get: (id: string) => of({ id }) } },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	TestBed.overrideComponent(BannerSlotForm, {
		set: {
			imports: [TranslocoTestingModule, ReactiveFormsModule, Select2, DateBox],
			schemas: [NO_ERRORS_SCHEMA],
		},
	});
	const fixture = TestBed.createComponent(BannerSlotForm);
	fixture.componentRef.setInput('slot', 'main');
	fixture.componentRef.setInput('existing', existing);
	const shown = async () => {
		fixture.detectChanges();
		await fixture.whenStable();
		fixture.detectChanges();
	};
	await shown();
	const box = (end: 'starts' | 'ends') =>
		(fixture.nativeElement as HTMLElement).querySelector(`#main_${end}`) as HTMLInputElement;
	const pick = async (end: 'starts' | 'ends', at: string) => {
		pickDay(box(end), at);
		await shown();
	};
	return { form: fixture.componentInstance, gateway, notifier, box, pick, shown };
}

it('keeps the days it was saved with, to the second, and a day written into the page changes nothing', async () => {
	const { form, gateway, box, shown } = await open(banner);
	expect(saidBy(box('starts'))).toEqual({ day: 'Sun, 1 Nov 2026 · 12:00 am', why: undefined });
	expect(saidBy(box('ends'))).toEqual({ day: 'Thu, 31 Dec 2026 · 11:59 pm', why: undefined });
	for (const end of ['starts', 'ends'] as const) {
		expect([box(end).type, box(end).readOnly]).toEqual(['text', true]);
		writeInto(box(end), '2099-01-01T00:00');
	}
	await shown();
	await form.save();
	expect(gateway.save.mock.lastCall?.[0]).toMatchObject({ startsAt: banner.startsAt, endsAt: banner.endsAt });
});

it('shows from now on and ends after its start, or it isn’t sent', async () => {
	const { form, gateway, box, pick } = await open(null);
	form.form.patchValue({ desktop: 'd1' });
	await pick('starts', '2026-12-01T00:00');
	expect(saidBy(box('starts')).why).toContain('Show from 1 Dec 2026, 12:00 am has already passed.');
	await form.save();
	await pick('starts', '2027-01-01T00:00');
	await pick('ends', '2026-12-31T23:59');
	expect(saidBy(box('ends')).why).toContain('Show until 31 Dec 2026, 11:59 pm is not after the start');
	await form.save();
	expect(gateway.save).not.toHaveBeenCalled();
	await pick('ends', '2027-01-31T23:59');
	await form.save();
	expect(gateway.save.mock.lastCall?.[0]).toMatchObject({
		startsAt: '2026-12-31T18:30:00.000Z',
		endsAt: '2027-01-31T18:29:00.000Z',
	});
});

it('says the API’s refusal of a day in the same words', async () => {
	const { form, gateway, notifier } = await open(banner);
	gateway.save.mockReturnValueOnce(
		throwError(() => refusedDay('banner.endsAt', '2026-12-01T04:30:00.000Z', 'before_now')),
	);
	await form.save();
	expect(notifier.showError).toHaveBeenCalledWith(
		expect.stringContaining('Show until 1 Dec 2026, 10:00 am has already passed.'),
	);
});
