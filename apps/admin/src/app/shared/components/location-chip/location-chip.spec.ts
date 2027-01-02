import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { LocationChipComponent } from './location-chip';

import type { LocationChip } from '@saha-textile/contracts';

async function mount(chip: LocationChip, compact = false) {
	TestBed.configureTestingModule({
		imports: [
			LocationChipComponent,
			TranslocoTestingModule.forRoot({
				langs: { en: { ur_pill_look_only: 'Looking only at {{name}}' } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: LocationsGateway, useValue: { chip: () => of(chip), switchTo: vi.fn(() => of(chip)) } },
			{ provide: NotificationService, useValue: { showError: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(LocationChipComponent);
	fixture.componentRef.setInput('compact', compact);
	const settle = async () => {
		for (let i = 0; i < 4; i++) {
			await new Promise((r) => setTimeout(r, 0));
			fixture.detectChanges();
		}
	};
	await settle();
	return { el: fixture.nativeElement as HTMLElement, settle };
}
const render = async (chip: LocationChip, compact = false) => (await mount(chip, compact)).el;

describe('the header location chip (accounts brief L2, L3)', () => {
	it('is fixed with a lock for staff who may not switch', async () => {
		const el = await render({
			current: { id: 'a', name: 'Barasat store', shortCode: 'BAR' },
			allLocations: false,
			choices: [{ id: 'a', name: 'Barasat store', shortCode: 'BAR' }],
			elsewhere: [],
			maySwitch: false,
			maySeeAll: false,
		});
		const chip = el.querySelector('#location_chip') as HTMLButtonElement;
		expect(chip.disabled).toBe(true);
		expect(chip.textContent).toContain('Barasat store');
		expect(el.querySelector('.ri-lock-line')).not.toBeNull();
	});
	it('opens a menu with All locations for owners', async () => {
		const el = await render({
			current: null,
			allLocations: true,
			choices: [{ id: 'a', name: 'Barasat store', shortCode: 'BAR' }],
			elsewhere: [],
			maySwitch: true,
			maySeeAll: true,
		});
		const toggle = el.querySelector('#location_chip > button') as HTMLButtonElement;
		expect(toggle.disabled).toBe(false);
		expect(toggle.textContent).toContain('location_all');
		const all = el.querySelector('#location_chip #location_chip_all') as HTMLButtonElement;
		expect(all.textContent).toContain('location_all');
		expect(all.classList).toContain('active');
		expect(el.querySelector('#location_chip')?.textContent).toContain('Barasat store');
		expect(el.querySelector('.ri-lock-line')).toBeNull();
	});
	it('offers "All my locations", marks Home, and lists a look-only location with an eye, to pick like the others', async () => {
		const el = await render({
			current: { id: 'mad', name: 'Madhyamgram store', shortCode: 'MAD' },
			allLocations: false,
			choices: [{ id: 'mad', name: 'Madhyamgram store', shortCode: 'MAD' }],
			elsewhere: [],
			lookOnly: [{ id: 'bar', name: 'Barasat warehouse', shortCode: 'BAR' }],
			maySwitch: true,
			maySeeAll: false,
			homeLocationId: 'mad',
		});
		expect(el.querySelector('#location_chip_all')?.textContent).toContain('ur_pill_all_mine');
		const entries = [...el.querySelectorAll<HTMLButtonElement>('#location_chip [ngbDropdownItem]')];
		expect(entries.find((entry) => entry.querySelector('.ri-home-4-line'))?.textContent).toContain(
			'Madhyamgram store',
		);
		const look = entries.find((entry) => entry.querySelector('.ri-eye-line')) as HTMLButtonElement;
		expect(look.textContent).toContain('Barasat warehouse');
		expect(look.disabled).toBe(false);
	});
	it('wears the eye, and says nothing can be changed there, while it sits on a look-only location', async () => {
		const bar = { id: 'bar', name: 'Barasat warehouse', shortCode: 'BAR' };
		const el = await render({
			current: bar,
			allLocations: false,
			choices: [],
			elsewhere: [],
			lookOnly: [bar],
			maySwitch: false,
			maySeeAll: false,
		});
		const chip = el.querySelector('#location_chip') as HTMLButtonElement;
		expect(chip.title).toBe('Looking only at Barasat warehouse');
		expect(chip.querySelector('.ri-eye-line')).not.toBeNull();
		expect(chip.querySelector('.ri-map-pin-2-line')).toBeNull();
	});
	it('shows the short code below desktop width, cut short where it does not fit, with the full name on hover', async () => {
		const mad = { id: 'mad', name: 'Madhyamgram store', shortCode: 'MADHYA' };
		const answer = { allLocations: false, choices: [mad], elsewhere: [], maySeeAll: false };
		const moves = await render({ ...answer, current: mad, maySwitch: true }, true);
		const toggle = moves.querySelector('#location_chip_compact > button') as HTMLButtonElement;
		expect(toggle.querySelector('small.text-truncate')?.textContent).toBe('MADHYA');
		expect(toggle.title).toBe('Madhyamgram store');
		TestBed.resetTestingModule();
		const fixed = await render({ ...answer, current: mad, maySwitch: false }, true);
		const chip = fixed.querySelector('#location_chip_compact') as HTMLButtonElement;
		expect(chip.querySelector('small.text-truncate')?.textContent).toBe('MADHYA');
		expect(chip.title).toBe('Madhyamgram store');
		expect(chip.querySelector('.ri-lock-line')).not.toBeNull();
	});
	it('lists every other location greyed with a lock and a hover name, never to pick (§3, 7 Dec 2026)', async () => {
		const el = await render({
			current: { id: 'mad', name: 'Madhyamgram store', shortCode: 'MAD' },
			allLocations: false,
			choices: [{ id: 'mad', name: 'Madhyamgram store', shortCode: 'MAD' }],
			elsewhere: [{ id: 'bar', name: 'Barasat warehouse', shortCode: 'BAR' }],
			maySwitch: true,
			maySeeAll: false,
		});
		// The pill's own button is titled with where it sits; the greyed location's title is on the piece round it.
		const wrap = el.querySelector('#location_chip span[title]') as HTMLElement;
		expect(wrap.title).toContain('location_no_access');
		const greyed = wrap.querySelector('button') as HTMLButtonElement;
		expect(greyed.disabled).toBe(true);
		expect(greyed.classList).toContain('disabled');
		expect(greyed.textContent).toContain('Barasat warehouse');
		expect(greyed.querySelector('.ri-lock-line')).not.toBeNull();
		// One line under "All my locations", one over the locations out of reach.
		expect(el.querySelectorAll('#location_chip hr')).toHaveLength(2);
	});
	describe('with many locations (the header, brief of 22 Dec 2026)', () => {
		const place = (n: number) => ({ id: `l${n}`, name: `Store ${n}`, shortCode: `S${n}X` });
		const many = (choices: number): LocationChip => ({
			current: null,
			allLocations: true,
			choices: Array.from({ length: choices }, (_, n) => place(n)),
			elsewhere: [{ id: 'far', name: 'Durgapur store', shortCode: 'DGP' }],
			lookOnly: [{ id: 'look', name: 'Barasat warehouse', shortCode: 'BAR' }],
			maySwitch: true,
			maySeeAll: true,
		});
		const rows = (el: HTMLElement) =>
			[...el.querySelectorAll('#location_chip .overflow-auto [ngbDropdownItem]')].map((row) =>
				row.textContent?.replace(/\s+/g, ' ').trim(),
			);

		it('has no search box up to ten locations', async () => {
			const el = await render(many(8));
			expect(rows(el)).toHaveLength(10);
			expect(el.querySelector('#location_chip input')).toBeNull();
			expect(el.textContent).not.toContain('location_count_hint');
		});

		it('finds a location by its name or short code past ten, and starts again at each opening', async () => {
			const { el, settle } = await mount(many(9));
			const toggle = el.querySelector('#location_chip > button') as HTMLButtonElement;
			const box = el.querySelector('#location_chip input') as HTMLInputElement;
			const type = async (words: string) => {
				box.value = words;
				box.dispatchEvent(new Event('input'));
				await settle();
			};
			expect(rows(el)).toHaveLength(11);
			expect(el.textContent).toContain('location_count_hint');
			toggle.click();
			await settle();
			expect(document.activeElement).toBe(box);
			await type(' store 3 ');
			expect(rows(el)).toEqual(['Store 3 S3X']);
			expect(el.querySelectorAll('.dropdown-header')).toHaveLength(1);
			await type('dgp');
			expect(rows(el)).toEqual(['Durgapur store']);
			await type('bar');
			expect(rows(el)).toEqual(['Barasat warehouse BAR']);
			expect(el.textContent).not.toContain('no_data_found');
			await type('nowhere');
			expect(rows(el)).toEqual([]);
			expect(el.textContent).toContain('no_data_found');
			// The way back to every location stays in reach.
			expect(el.querySelector('#location_chip_all')).not.toBeNull();
			toggle.click();
			await settle();
			expect(box.value).toBe('nowhere');
			toggle.click();
			await settle();
			expect([box.value, rows(el).length]).toEqual(['', 11]);
		});
	});
});
