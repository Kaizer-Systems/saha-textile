import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';

import { ActsAtDirective, LOOK_ONLY_WORDS, RecordAtDirective } from './acts-at.directive';

import type { RecordLocations } from '@shared/util/location-reach';

/** An action on a record of a location the person can only look at is greyed, with the reason on hover. */

const WHY = 'You can only look at this location.';

@Component({
	imports: [ActsAtDirective, RecordAtDirective],
	template: `
		<div [appRecordAt]="record()">
			<button
				id="named"
				[title]="name()"
				[appActsAt]="at()"
				(click)="pressed('named')"
			>
				<i (click)="pressed('icon')"></i>
			</button>
			<button
				id="plain"
				appActsAt
				actsAtNeed="actEvery"
				(click)="pressed('plain')"
			></button>
		</div>
		<button
			id="alone"
			appActsAt
			(click)="pressed('alone')"
		></button>
	`,
})
class Host {
	readonly record = signal<RecordLocations>(['barasat', 'madhyamgram']);
	readonly at = signal<RecordLocations>('madhyamgram');
	readonly name = signal('Edit');
	readonly pressed = vi.fn();
}

async function page() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			Host,
			TranslocoTestingModule.forRoot({
				langs: { en: { [LOOK_ONLY_WORDS]: WHY } },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{
				provide: LocationsGateway,
				useValue: {
					chip: () =>
						of({
							current: null,
							choices: [{ id: 'barasat', name: 'Barasat shop', shortCode: 'BAR' }],
							lookOnly: [{ id: 'madhyamgram', name: 'Madhyamgram shop', shortCode: 'MAD' }],
							elsewhere: [],
							maySeeAll: false,
						}),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(Host);
	fixture.detectChanges();
	const button = (id: string) => (fixture.nativeElement as HTMLElement).querySelector(`#${id}`) as HTMLElement;
	await vi.waitFor(() => {
		fixture.detectChanges();
		expect(button('named').getAttribute('aria-disabled')).toBe('true');
	});
	return { fixture, host: fixture.componentInstance, button };
}

describe('an action at a location', () => {
	it('is greyed where the person can only look, says why, and does nothing when pressed', async () => {
		const { host, button } = await page();
		const named = button('named');
		expect([named.classList.contains('opacity-50'), named.title]).toEqual([true, WHY]);
		named.click();
		(named.querySelector('i') as HTMLElement).click();
		expect(host.pressed).not.toHaveBeenCalled();
	});

	it('takes the page’s own record when it names none, and needs every location when it says so', async () => {
		const { fixture, host, button } = await page();
		// The order is split between a shop they work at and one they only look at.
		expect(button('plain').title).toBe(WHY);
		host.record.set(['barasat']);
		fixture.detectChanges();
		expect([button('plain').getAttribute('aria-disabled'), button('plain').hasAttribute('title')]).toEqual([
			null,
			false,
		]);
		button('plain').click();
		button('alone').click();
		expect(host.pressed.mock.calls).toEqual([['plain'], ['alone']]);
	});

	it('gets its own name back when it is offered again, the newest one', async () => {
		const { fixture, host, button } = await page();
		// The language changed while it was greyed: the reason stays, the new name waits.
		host.name.set('সম্পাদনা');
		fixture.detectChanges();
		expect(button('named').title).toBe(WHY);
		host.at.set('barasat');
		fixture.detectChanges();
		expect(button('named').title).toBe('সম্পাদনা');
		button('named').click();
		expect(host.pressed).toHaveBeenCalledWith('named');
	});

	it('keeps a name its own binding wrote in the same turn it was offered again', async () => {
		const { fixture, host, button } = await page();
		host.name.set('Change');
		host.at.set('barasat');
		fixture.detectChanges();
		expect(button('named').title).toBe('Change');
	});

	it('stops listening when it goes', async () => {
		const { fixture, button } = await page();
		const removed = vi.spyOn(button('named'), 'removeEventListener');
		fixture.destroy();
		expect(removed).toHaveBeenCalledWith('click', expect.any(Function), true);
	});
});
