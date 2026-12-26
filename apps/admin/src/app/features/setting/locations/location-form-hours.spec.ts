import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CompanyGateway } from '@core/company/company.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';
import { pickRow, timeIn } from '@shared/ui/time-box/time-box.testing';

import { DEFAULT_HOURS, LocationFormPage } from './location-form';

import type { LocationHours } from '@saha-textile/contracts';

/** A location's days, hours and named shifts (brief 26 N4), on their own tab beside its details. */

async function location(saved?: { id: string; name: string; shortCode: string; hours: LocationHours[] }) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			LocationFormPage,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			...(saved
				? [{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: saved.id })) } }]
				: []),
			// The signatures a location's documents may stamp (locations brief §9b), read without the network.
			{ provide: DocumentFormatService, useValue: { signatures: () => of({ signatures: [] }) } },
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			// Settings › Shop details: a new location starts in the company's home State (audit MC-05).
			{ provide: StockGateway, useValue: { shopDetails: () => of({ homeStateCode: '19' }) } },
			{
				provide: LocationsGateway,
				useValue: {
					list: vi.fn(() => of(saved ? [saved] : [])),
					create: vi.fn(() => of({})),
					save: vi.fn(() => of({})),
					setActive: vi.fn(() => of({})),
				},
			},
			{ provide: CompanyGateway, useValue: { registrations: () => of([]) } },
			{ provide: AuthStore, useValue: { permissions: signal(['setting.index', 'location.edit']) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(LocationFormPage);
	const settle = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((resolve) => setTimeout(resolve, 0));
			fixture.detectChanges();
		}
	};
	await settle();
	const find = <T extends HTMLElement = HTMLInputElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const enter = async (selector: string, value: string) => {
		const box = find(selector) as HTMLInputElement;
		box.value = value;
		box.dispatchEvent(new Event('input'));
		await settle();
	};
	const pick = async (selector: string, time: string) => {
		pickRow(find(selector), time);
		await settle();
	};
	return { fixture, page: fixture.componentInstance, find, enter, pick, settle };
}

describe('a location’s days, hours and shifts (N4)', () => {
	it('shows the details first, and the days and hours on their own tab', async () => {
		const { fixture, page, find, settle } = await location();
		const details = find<HTMLButtonElement>('#location_tab_details') as HTMLButtonElement;
		const hours = find<HTMLButtonElement>('#location_tab_hours') as HTMLButtonElement;
		expect([page.tab(), details.classList.contains('btn-theme'), find('#location_open_1')]).toEqual([
			'details',
			true,
			null,
		]);
		hours.click();
		await settle();
		expect([page.tab(), hours.classList.contains('btn-theme'), find('#location_shift_add') === null]).toEqual([
			'hours',
			true,
			false,
		]);
		// Payfix (REQUEST-24): both tables size their columns to what they hold, the shift headers short, on one line.
		const tables = [...(fixture.nativeElement as HTMLElement).querySelectorAll('table')];
		expect(tables.map((t) => [...t.querySelectorAll('th')].every((th) => /\bholds-/.test(th.className)))).toEqual([
			true,
			true,
		]);
		expect([...(tables[1]?.querySelectorAll('th') ?? [])].map((th) => th.textContent?.trim())).toEqual([
			'location_shift',
			'location_from',
			'location_to',
			'location_shift_full_day_short',
			'location_shift_grace_short',
			'',
		]);
		details.click();
		await settle();
		expect([page.tab(), find('#location_shift_add')]).toEqual(['details', null]);
	});

	it('opens Monday to Saturday 10:00 to 20:00 with Sunday closed, and changes a day from there', async () => {
		const { page, find, pick, settle } = await location();
		expect(DEFAULT_HOURS.map((h) => [h.day, h.open, h.from, h.to])).toEqual([
			[0, false, '10:00', '20:00'],
			...[1, 2, 3, 4, 5, 6].map((d) => [d, true, '10:00', '20:00']),
		]);
		expect([page.hours(), page.form().hours]).toEqual([DEFAULT_HOURS, undefined]);
		page.tab.set('hours');
		await settle();
		expect([find('#location_open_0')?.checked, find('#location_open_1')?.checked]).toEqual([false, true]);
		find('#location_open_0')?.click();
		await settle();
		await pick('#location_from_1', '09:30');
		await pick('#location_to_1', '21:00');
		expect(page.form().hours?.slice(0, 3)).toEqual([
			{ day: 0, open: true, from: '10:00', to: '20:00' },
			{ day: 1, open: true, from: '09:30', to: '21:00' },
			{ day: 2, open: true, from: '10:00', to: '20:00' },
		]);
	});

	it('offers To only after From, and holds Save while a day closes no later than it opens', async () => {
		const { page, find, pick, settle } = await location();
		page.form.update((f) => ({ ...f, name: 'Barasat', shortCode: 'BRS' }));
		page.tab.set('hours');
		await settle();
		const save = find<HTMLButtonElement>('#location_save') as HTMLButtonElement;
		const said = () => find('.invalid-feedback')?.textContent?.trim();
		// No row of the list is before opening, so a pick can't close the day first.
		await pick('#location_to_1', '10:00');
		expect([timeIn(find('#location_to_1')), page.form().hours]).toEqual(['20:00', undefined]);
		await pick('#location_to_1', '10:15');
		expect([page.form().hours?.[1]?.to, page.hoursWrong(), save.disabled]).toEqual(['10:15', false, false]);
		// Opening later than it closes is said under the table; the time it closes stays to be picked again.
		await pick('#location_from_1', '11:00');
		expect([timeIn(find('#location_to_1')), page.hoursWrong(), save.disabled, said()]).toEqual([
			'10:15',
			true,
			true,
			'location_problem_closes_too_early',
		]);
		await pick('#location_to_1', '11:15');
		expect([page.hoursWrong(), save.disabled, said()]).toEqual([false, false, undefined]);
	});

	it('lets a row kept from before stand until it is changed, and a time on no quarter hour with it', async () => {
		const hours = DEFAULT_HOURS.map((h) => (h.day === 1 ? { ...h, from: '20:10', to: '10:00' } : h));
		const { page, find, pick, settle } = await location({
			id: 'loc_1',
			name: 'Barasat',
			shortCode: 'BRS',
			hours,
		});
		page.tab.set('hours');
		await settle();
		const save = find<HTMLButtonElement>('#location_save') as HTMLButtonElement;
		expect([timeIn(find('#location_from_1')), timeIn(find('#location_to_1'))]).toEqual(['20:10', '10:00']);
		expect([page.hoursWrong(), save.disabled]).toEqual([false, false]);
		await pick('#location_from_1', '20:15');
		expect([page.hoursWrong(), save.disabled]).toEqual([true, true]);
		await pick('#location_to_1', '21:00');
		expect([page.hoursWrong(), save.disabled]).toEqual([false, false]);
	});

	it('adds named shifts under the next free code, kept within a day and the grace allowed, and removes them', async () => {
		const { page, find, enter, pick, settle } = await location();
		page.tab.set('hours');
		await settle();
		find<HTMLButtonElement>('#location_shift_add')?.click();
		await settle();
		expect(page.form().shifts).toEqual([
			{ key: 'S1', name: '', start: '10:00', end: '19:00', fullDayHours: 8, graceMinutes: 10 },
		]);
		find<HTMLButtonElement>('#location_shift_add')?.click();
		await settle();
		await enter('#location_shift_name_1', 'Evening');
		await pick('#location_shift_start_1', '14:00');
		await pick('#location_shift_end_1', '22:00');
		await enter('#location_shift_hours_1', '30');
		await enter('#location_shift_grace_1', '300');
		expect(page.form().shifts?.[1]).toEqual({
			key: 'S2',
			name: 'Evening',
			start: '14:00',
			end: '22:00',
			fullDayHours: 24,
			graceMinutes: 240,
		});
		page.setShift(1, { start: '', end: '', fullDayHours: 0, graceMinutes: -5 });
		expect(page.form().shifts?.[1]).toMatchObject({
			start: '14:00',
			end: '22:00',
			fullDayHours: 0.5,
			graceMinutes: 0,
		});
		page.setShift(1, { fullDayHours: 'long', graceMinutes: 'some' });
		expect(page.form().shifts?.[1]).toMatchObject({ fullDayHours: 0.5, graceMinutes: 0 });
		// The first shift is left as it was.
		expect(page.form().shifts?.[0]?.name).toBe('');
		find<HTMLButtonElement>('#location_shift_remove_0')?.click();
		await settle();
		expect(page.form().shifts?.map((sh) => sh.key)).toEqual(['S2']);
		page.addShift();
		expect(page.form().shifts?.map((sh) => sh.key)).toEqual(['S2', 'S3']);
	});

	it('changes or removes no shift on a location without any', async () => {
		const { page } = await location();
		page.setShift(0, { name: 'Morning' });
		expect(page.form().shifts).toEqual([]);
		page.form.update((f) => ({ ...f, shifts: undefined }));
		page.removeShift(0);
		expect(page.form().shifts).toEqual([]);
	});

	it('holds Save while a shift has no name', async () => {
		const { page, find, settle } = await location();
		page.form.update((f) => ({ ...f, name: 'Barasat', shortCode: 'BRS' }));
		await settle();
		const save = find<HTMLButtonElement>('#location_save') as HTMLButtonElement;
		expect([page.unnamedShift(), save.disabled]).toEqual([false, false]);
		page.addShift();
		await settle();
		expect([page.unnamedShift(), save.disabled]).toEqual([true, true]);
		page.setShift(0, { name: '  ' });
		expect(page.unnamedShift()).toBe(true);
		page.setShift(0, { name: 'Morning' });
		await settle();
		expect([page.unnamedShift(), save.disabled]).toEqual([false, false]);
	});
});
