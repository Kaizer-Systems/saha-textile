import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ArtReader, type ArtReading } from '@core/gift-cards/art-reader';
import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';

import { BulkDesignsPopup } from './bulk-designs-popup';

import type { GiftCardOccasion } from '@saha-textile/contracts';

/** Add designs in bulk: each file filed by its name, checked, and added in order; the rest listed with the reason. */

const good: ArtReading = {
	facts: { width: 2048, height: 1292, bytes: 1_000_000, type: 'image/png' },
	url: 'blob:art',
	pixels: new Uint8ClampedArray([250, 240, 220, 255]),
};
const small: ArtReading = { ...good, facts: { ...good.facts, width: 1600, height: 1200 } };

const occasions = [
	{ id: 'o1', name: { en: 'Durga Puja', bn: 'দুর্গাপুজো' } },
	{ id: 'o2', name: { en: 'Birthday' } },
	{ id: 'o3', name: { bn: 'শুধু বাংলা' } },
] as unknown as GiftCardOccasion[];

const file = (name: string) => new File(['png'], name, { type: 'image/png' });

/** A FileList as the input gives it. */
const files = (...names: string[]) => names.map(file) as unknown as FileList;

function render() {
	TestBed.resetTestingModule();
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		addDesign: vi.fn(() => of({ id: 'd9' })),
		storeArt: vi.fn(async (chosen: File) => `uploads/${chosen.name}`),
	};
	const reader = {
		read: vi.fn(async (chosen: File) => (chosen.name.includes('birthday-9') ? small : good)),
	};
	TestBed.configureTestingModule({
		imports: [
			BulkDesignsPopup,
			TranslocoTestingModule.forRoot({
				langs: GIFT_CARD_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: GiftCardsGateway, useValue: gateway },
			{ provide: ArtReader, useValue: reader },
		],
	});
	const fixture = TestBed.createComponent(BulkDesignsPopup);
	fixture.componentInstance.occasions.set(occasions);
	fixture.detectChanges();
	return {
		fixture,
		popup: fixture.componentInstance,
		el: fixture.nativeElement as HTMLElement,
		modal,
		gateway,
		reader,
	};
}

describe('Add designs in bulk', () => {
	it('a picture the server refuses says why on its row, in the reader’s language', async () => {
		const { popup, gateway, fixture, el } = render();
		TestBed.inject(TranslocoService).setActiveLang('bn');
		await popup.choose(files('saha-textile-gift-card-01-durga-puja-1.png'));
		gateway.addDesign.mockReturnValueOnce(
			throwError(() => refusedGiftCard('not_png_or_jpg', { width: 0, height: 0, needWidth: 2048 })),
		);
		await popup.add();
		fixture.detectChanges();
		expect(popup.rows().map((row) => row.state)).toEqual(['failed']);
		expect(el.textContent).toContain(GIFT_CARD_REFUSALS.bn['gd_refused_kind']);
	});

	it('files each picture by its name, in occasion and design order, with the reasons for the rest', async () => {
		const { popup, fixture, el } = render();
		await popup.choose(null);
		expect(popup.rows()).toEqual([]);
		expect(popup.ready()).toBe(false);
		await popup.choose(
			files(
				'saha-textile-gift-card-01-durga-puja-2.png',
				'saha-textile-gift-card-02-durga-puja-1.png',
				'saha-textile-gift-card-03-birthday-1.jpg',
				'saha-textile-gift-card-04-birthday-9.png',
				'saha-textile-gift-card-05-diwali-1.png',
				'durga.png',
			),
		);
		expect(popup.rows().map((row) => [row.file.name, row.order, row.problem])).toEqual([
			['durga.png', 0, 'gd_bulk_bad_name'],
			['saha-textile-gift-card-05-diwali-1.png', 1, 'gd_bulk_no_occasion'],
			['saha-textile-gift-card-03-birthday-1.jpg', 1, null],
			['saha-textile-gift-card-04-birthday-9.png', 9, 'gd_bulk_failed_checks'],
			['saha-textile-gift-card-02-durga-puja-1.png', 1, null],
			['saha-textile-gift-card-01-durga-puja-2.png', 2, null],
		]);
		expect(popup.addable()).toBe(3);
		expect(popup.ready()).toBe(true);
		fixture.detectChanges();
		expect(el.textContent).toContain('gd_bulk_no_occasion');
	});

	it('names occasions in the admin’s language, else in English', async () => {
		const { popup } = render();
		TestBed.inject(TranslocoService).setActiveLang('bn');
		await popup.choose(
			files('saha-textile-gift-card-01-durga-puja-1.png', 'saha-textile-gift-card-02-birthday-1.png'),
		);
		expect(popup.rows().map((row) => popup.occasionName(row))).toEqual(['Birthday', 'দুর্গাপুজো']);
	});

	it('turns a picture that cannot be read into a failed check', async () => {
		const { popup, reader } = render();
		reader.read.mockRejectedValueOnce(new Error('gift_card_art_unreadable'));
		await popup.choose(files('saha-textile-gift-card-01-durga-puja-1.png'));
		expect(popup.rows()[0]?.problem).toBe('gd_bulk_failed_checks');
	});

	it('adds each in turn with its suggested text colour; one that failed is added by the next press', async () => {
		const { popup, gateway, modal } = render();
		await popup.choose(
			files('saha-textile-gift-card-01-durga-puja-1.png', 'saha-textile-gift-card-02-durga-puja-2.png', 'x.png'),
		);
		gateway.addDesign.mockReturnValueOnce(throwError(() => new Error('down')));
		await popup.add();
		// A bulk add puts the words on the left (gift card face brief, 11 Dec 2026).
		const written = { occasionId: 'o1', name: {}, textTone: 'dark', wordsSide: 'left', live: true };
		const sent = (name: string) => [{ ...written, artKey: `uploads/${name}` }, name];
		const first = sent('saha-textile-gift-card-01-durga-puja-1.png');
		const second = sent('saha-textile-gift-card-02-durga-puja-2.png');
		expect(gateway.addDesign.mock.calls).toEqual([first, second]);
		expect(popup.rows().map((row) => [row.state, row.problem])).toEqual([
			['waiting', 'gd_bulk_bad_name'],
			['failed', 'gd_save_failed'],
			['added', null],
		]);
		expect(popup.done()).toBe(true);
		// Pressed again, only the one that failed is sent, under the name it had.
		expect([popup.addable(), popup.ready()]).toEqual([1, true]);
		await popup.add();
		expect(gateway.addDesign.mock.calls).toEqual([first, second, first]);
		expect(popup.rows().map((row) => [row.state, row.problem])).toEqual([
			['waiting', 'gd_bulk_bad_name'],
			['added', null],
			['added', null],
		]);
		expect([popup.addable(), popup.ready()]).toEqual([0, false]);
		popup.close();
		expect(modal.close).toHaveBeenCalledWith(true);
	});

	it('matches an occasion whose name has an apostrophe or brackets by its file name (owner, 11 Dec 2026)', async () => {
		const { popup } = render();
		popup.occasions.set([
			...occasions,
			{ id: 'o4', name: { en: "Mother's Day" } },
			{ id: 'o5', name: { en: 'Holi (Dol)' } },
		] as unknown as GiftCardOccasion[]);
		await popup.choose(
			files(
				'saha-textile-gift-card-01-mothers-day-1.png',
				'saha-textile-gift-card-02-holi-1.png',
				'saha-textile-gift-card-03-holi-dol-2.png',
			),
		);
		expect(popup.rows().map((row) => [row.file.name, row.occasion?.id ?? null, row.problem])).toEqual([
			['saha-textile-gift-card-02-holi-1.png', 'o5', null],
			['saha-textile-gift-card-03-holi-dol-2.png', 'o5', null],
			['saha-textile-gift-card-01-mothers-day-1.png', 'o4', null],
		]);
	});

	it('closes saying nothing was added', () => {
		const { popup, modal } = render();
		popup.close();
		expect(modal.close).toHaveBeenCalledWith(false);
	});
});
