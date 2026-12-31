import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { type Observable, delay, of } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { ContentBlocksGateway } from '@core/media/content-blocks.gateway';
import { MediaGateway } from '@core/media/media.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { BannerSlotForm } from './banner-slot-form';

/** A banner's schedule is India time, whatever zone the computer is set to, and saving it unchanged moves nothing. */

const open = async (
	existing: Record<string, unknown>,
	get: (id: string) => Observable<unknown> = (id) => of({ id }),
	meanwhile: (page: BannerSlotForm) => void = () => undefined,
) => {
	const gateway = { save: vi.fn((_block: Record<string, unknown>) => of({})) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: ContentBlocksGateway, useValue: gateway },
			{ provide: MediaGateway, useValue: { get } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	TestBed.overrideComponent(BannerSlotForm, { set: { imports: [], template: '' } });
	const start = vi.spyOn(BannerSlotForm.prototype, 'ngOnInit');
	const fixture = TestBed.createComponent(BannerSlotForm);
	fixture.componentRef.setInput('slot', 'main');
	fixture.componentRef.setInput('existing', {
		images: { desktop: 'd1', tablet: null, phone: null },
		containsText: false,
		heading: {},
		subheading: {},
		ctaLabel: {},
		alt: {},
		link: null,
		status: 'active',
		...existing,
	});
	// The form reads its pictures when it starts, once.
	fixture.detectChanges();
	meanwhile(fixture.componentInstance);
	await start.mock.results[0]?.value;
	expect(start).toHaveBeenCalledOnce();
	start.mockRestore();
	return { page: fixture.componentInstance, saved: () => gateway.save.mock.lastCall?.[0] };
};

it('shows a banner’s start and end in India time, and saves them as they were', async () => {
	// Midnight on 1 April, and a minute before midnight on 30 April, in India.
	const kept = { startsAt: '2027-03-31T18:30:00.000Z', endsAt: '2027-04-30T18:29:00.000Z' };
	const { page, saved } = await open(kept);
	expect(page.form.getRawValue()).toMatchObject({ startsAt: '2027-04-01T00:00', endsAt: '2027-04-30T23:59' });
	await page.save();
	expect(saved()).toMatchObject(kept);
	await page.save();
	expect(saved()).toMatchObject(kept);
});

it('keeps no time for an empty box, and reads a typed one as India time', async () => {
	const { page, saved } = await open({ startsAt: null, endsAt: null });
	expect(page.form.getRawValue()).toMatchObject({ startsAt: '', endsAt: '' });
	page.form.patchValue({ startsAt: '2027-04-01T01:30' });
	await page.save();
	expect(saved()).toMatchObject({ startsAt: '2027-03-31T20:00:00.000Z', endsAt: null });
});

it('shows the picture chosen or taken off while the saved ones are still being read', async () => {
	const saved = { images: { desktop: 'd1', tablet: 't1', phone: 'p1' }, imageVersions: { p1: 'crop', d1: 'wide' } };
	const { page } = await open(
		saved,
		(id) => of({ id }).pipe(delay(5)),
		(form) => {
			// Another picture, none at all, and nothing done.
			form.pick('desktop', { id: 'new' } as never);
			form.pick('tablet', null as never);
		},
	);
	expect(page.previews()).toEqual({ desktop: { id: 'new' }, tablet: null, phone: { id: 'p1', versionId: 'crop' } });
	expect(page.form.getRawValue()).toMatchObject({ desktop: 'new', tablet: null, phone: 'p1' });
});

it('keeps the version chosen for the same picture while it is still being read', async () => {
	const { page } = await open(
		{ imageVersions: { d1: 'wide' } },
		(id) => of({ id }).pipe(delay(5)),
		(form) => form.pick('desktop', { id: 'd1', versionId: 'square' } as never),
	);
	expect(page.previews().desktop).toEqual({ id: 'd1', versionId: 'square' });
	expect(page.imageVersions()).toEqual({ d1: 'square' });
});
