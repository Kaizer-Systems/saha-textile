import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { type Observable, delay, of } from 'rxjs';
import { expect, it, vi } from 'vitest';

import { ContentBlocksGateway } from '@core/media/content-blocks.gateway';
import { MediaGateway } from '@core/media/media.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { BannerSlotForm } from './banner-slot-form';

/** A banner's schedule is India time, whatever zone the computer is set to, and saving it unchanged moves nothing. */

const READ_AT = '2027-01-01T04:30:00.000Z';

const open = async (
	existing: Record<string, unknown>,
	get: (id: string) => Observable<unknown> = (id) => of({ id }),
	meanwhile: (page: BannerSlotForm) => void = () => undefined,
) => {
	const gateway = {
		save: vi.fn((_block: Record<string, unknown>): Observable<{ updatedAt?: string }> => of({})),
		remove: vi.fn(() => of({})),
	};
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
		updatedAt: READ_AT,
		...existing,
	});
	// The form reads its pictures when it starts, once.
	fixture.detectChanges();
	meanwhile(fixture.componentInstance);
	await start.mock.results[0]?.value;
	expect(start).toHaveBeenCalledOnce();
	start.mockRestore();
	return { page: fixture.componentInstance, fixture, gateway, saved: () => gateway.save.mock.lastCall?.[0] };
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

it('names the banner it was filled from, also when the page reads a newer one of somebody else', async () => {
	const { page, fixture, gateway, saved } = await open({ key: 'home:-:hero:main' });
	const theirs = { ...fixture.componentInstance.existing(), heading: { en: 'Theirs' }, updatedAt: 'newer' };
	fixture.componentRef.setInput('existing', theirs);
	gateway.save.mockReturnValueOnce(of({ updatedAt: '2027-01-02T04:30:00.000Z' }));
	await page.save();
	expect(saved()).toMatchObject({ heading: {}, expectedUpdatedAt: READ_AT });
	// Saved again, it is made from its own last save.
	await page.save();
	expect(saved()).toMatchObject({ expectedUpdatedAt: '2027-01-02T04:30:00.000Z' });
});

it('names no banner for a slot that has none: a new one, one removed, one without a save time', async () => {
	const { page, saved } = await open({ key: 'home:-:hero:main' });
	await page.remove();
	await page.save();
	expect(saved()).toMatchObject({ expectedUpdatedAt: null });
	const bare = await open({ updatedAt: undefined });
	await bare.page.save();
	expect(bare.saved()).toMatchObject({ expectedUpdatedAt: null });
});
