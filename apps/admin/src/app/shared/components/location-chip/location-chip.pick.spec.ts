import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { LOST_SENTENCES, noAnswer } from '@shared/util/lost-answer.testing';

import { LocationChipComponent } from './location-chip';

import type { LocationChip } from '@saha-textile/contracts';

const chosen: LocationChip = {
	current: { id: 'b', name: 'Barasat store', shortCode: 'BAR' },
	allLocations: false,
	choices: [
		{ id: 'a', name: 'Gariahat store', shortCode: 'GAR' },
		{ id: 'b', name: 'Barasat store', shortCode: 'BAR' },
	],
	elsewhere: [],
	maySwitch: true,
	maySeeAll: false,
};

function pill(switchTo: LocationsGateway['switchTo']) {
	const gateway = { chip: vi.fn(() => of(chosen)), switchTo: vi.fn(switchTo) };
	const notifier = { showError: vi.fn() };
	const queries = new QueryClient();
	const refreshed = vi.spyOn(queries, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			LocationChipComponent,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						ur_refused_location_switch_refused: 'That location is not one of yours.',
						no_answer_again: LOST_SENTENCES.no_answer_again.en,
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
			}),
		],
		providers: [
			provideTanStackQuery(queries),
			{ provide: LocationsGateway, useValue: gateway },
			{ provide: NotificationService, useValue: notifier },
		],
	});
	TestBed.overrideComponent(LocationChipComponent, { set: { imports: [], template: '' } });
	const chip = TestBed.createComponent(LocationChipComponent).componentInstance;
	return { chip, gateway, notifier, queries, refreshed };
}

describe('picking a location on the header chip', () => {
	it('keeps the chip the API answered and refreshes every list but the locations', async () => {
		const { chip, gateway, notifier, queries, refreshed } = pill(() => of(chosen));
		await chip.pick('b');
		expect(gateway.switchTo).toHaveBeenCalledWith('b');
		expect(queries.getQueryData(LOCATION_KEYS.chip)).toEqual(chosen);
		const predicate = refreshed.mock.lastCall?.[0]?.predicate;
		expect(predicate?.({ queryKey: ['orders'] } as never)).toBe(true);
		expect(predicate?.({ queryKey: ['locations', 'chip'] } as never)).toBe(false);
		expect(notifier.showError).not.toHaveBeenCalled();
	});

	it.each([
		[
			'the server’s own code',
			{ error: { issues: [{ path: [], code: 'location_switch_refused', message: 'No' }] } },
		],
		['an answer with no code', null],
	])('says a refused move in words and reads only the pill again (%s)', async (_case, error) => {
		const { chip, notifier, refreshed } = pill(() =>
			throwError(() => new HttpErrorResponse({ status: 403, error })),
		);
		await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
		await chip.pick('b');
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith('That location is not one of yours.');
		expect(refreshed).toHaveBeenCalledExactlyOnceWith({ queryKey: LOCATION_KEYS.chip });
	});

	it('says that no answer came, never that the location is not theirs, and reads the pill again', async () => {
		const { chip, notifier, refreshed } = pill(() => throwError(() => noAnswer('no_answer_again')));
		await firstValueFrom(TestBed.inject(TranslocoService).load('en'));
		await chip.pick('b');
		expect(notifier.showError).toHaveBeenCalledExactlyOnceWith(LOST_SENTENCES.no_answer_again.en);
		expect(refreshed).toHaveBeenCalledExactlyOnceWith({ queryKey: LOCATION_KEYS.chip });
	});
});
