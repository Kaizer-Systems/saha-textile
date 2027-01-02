import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { dayLimits, refusedDay } from '@core/date-rules/day-limits.testing';
import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ActiveLanguages } from '@core/i18n/active-languages';

import { OccasionPopup } from './occasion-popup';

import type { GiftCardOccasion } from '@saha-textile/contracts';

/** Add an occasion (picture gh-admin-add-occasion): names per language, kind, season, Live; Edit uses it too. */

function render(languages?: string[]) {
	TestBed.resetTestingModule();
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		addOccasion: vi.fn(() => of({ id: 'o9' })),
		saveOccasion: vi.fn(() => of({ id: 'o1' })),
	};
	TestBed.configureTestingModule({
		imports: [
			OccasionPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: GIFT_CARD_REFUSALS.en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: GiftCardsGateway, useValue: gateway },
			dayLimits('2026-12-26').provider,
			...(languages ? [{ provide: ActiveLanguages, useValue: { list: () => languages } }] : []),
		],
	});
	const fixture = TestBed.createComponent(OccasionPopup);
	fixture.detectChanges();
	return { fixture, popup: fixture.componentInstance, el: fixture.nativeElement as HTMLElement, modal, gateway };
}

const durga = {
	id: 'o1',
	name: { en: 'Durga Puja', bn: 'দুর্গাপুজো' },
	kind: 'festival',
	season: { from: '2026-09-15', to: '2026-10-25', everyYear: true },
	live: true,
	updatedAt: '2027-01-01T04:30:00.000Z',
} as unknown as GiftCardOccasion;

describe('Add an occasion', () => {
	it('types each language’s name under its own switch, and needs the English one', () => {
		const { popup, el } = render();
		expect(popup.locales).toEqual(['en', 'bn']);
		expect(popup.languageName('bn')).toBe('বাংলা');
		expect(el.querySelector('#gh_lang_bn')).not.toBeNull();
		expect(popup.ready()).toBe(false);
		popup.language.set('bn');
		popup.setName('দুর্গাপুজো');
		expect(popup.ready()).toBe(false);
		popup.language.set('en');
		expect(popup.name()).toBe('');
		popup.setName('Durga Puja');
		expect(popup.name()).toBe('Durga Puja');
		expect(popup.ready()).toBe(true);
		popup.busy.set(true);
		expect(popup.ready()).toBe(false);
	});

	it('starts on English when the shop lists no languages', () => {
		expect(render([]).popup.language()).toBe('en');
	});

	it('adds an occasion with its names trimmed, its kind, season and Live', async () => {
		const { popup, gateway, modal } = render();
		popup.setName('  Chhath Puja ');
		popup.kind.set('festival');
		popup.season.set({ from: '2026-11-01', to: '2026-11-10', everyYear: true });
		popup.live.set(false);
		await popup.save();
		expect(gateway.addOccasion).toHaveBeenCalledWith({
			name: { en: 'Chhath Puja' },
			kind: 'festival',
			season: { from: '2026-11-01', to: '2026-11-10', everyYear: true },
			live: false,
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'o9' });
	});

	it('edits an occasion in the same popup, and says why when it is refused', async () => {
		const { popup, gateway, modal } = render();
		popup.edit(durga);
		expect([popup.name(), popup.kind(), popup.live()]).toEqual(['Durga Puja', 'festival', true]);
		popup.pickKind({ value: 'life_event' });
		expect(popup.kind()).toBe('life_event');
		expect(popup.kindData().map((o) => o.value)).toEqual([...popup.kinds]);
		await popup.save();
		expect(gateway.saveOccasion).toHaveBeenCalledWith(
			'o1',
			expect.objectContaining({
				season: durga.season,
				expectedUpdatedAt: durga.updatedAt,
			}),
		);
		expect(modal.close).toHaveBeenCalledWith({ id: 'o1' });
		gateway.saveOccasion.mockReturnValueOnce(throwError(() => new Error('taken')));
		await popup.save();
		expect(popup.problem()).toBe('gh_occasion_failed');
		expect(popup.busy()).toBe(false);
		gateway.saveOccasion.mockReturnValueOnce(throwError(() => refusedGiftCard('gift_card_season_order')));
		await popup.save();
		expect(popup.problem()).toBe('The last day comes before the first. Pick the dates again.');
		gateway.saveOccasion.mockReturnValueOnce(throwError(() => refusedGiftCard('stale_revision')));
		await popup.save();
		expect(popup.problem()).toBe('Someone else saved this first. Reload to see their changes.');
		expect(popup.name()).toBe('Durga Puja');
		const far = refusedDay('occasionSeason.to', '2062-10-30', 'beyond_horizon', { last: '2027-12-26' });
		gateway.saveOccasion.mockReturnValueOnce(throwError(() => far));
		await popup.save();
		expect(popup.problem()).toContain('date_refused_said');
	});
});
