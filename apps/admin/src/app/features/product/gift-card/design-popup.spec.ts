import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { BrandGateway, NO_BRAND } from '@core/brand/brand.gateway';
import { ArtReader, type ArtReading } from '@core/gift-cards/art-reader';
import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { ActiveLanguages } from '@core/i18n/active-languages';

import { DesignPopup } from './design-popup';

import type { GiftCardDesign, GiftCardOccasion } from '@saha-textile/contracts';

/** Add a design (picture gd-add): the picture and its checks, names, occasion, text colour, Live; then its art. */

const dark = (count = 16) => new Uint8ClampedArray(Array.from({ length: count }, () => [110, 20, 24, 255]).flat());
const busy = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);

const reading = (more: Partial<ArtReading['facts']> = {}, pixels = dark()): ArtReading => ({
	facts: { width: 2048, height: 1292, bytes: 3.9 * 1024 * 1024, type: 'image/png', ...more },
	url: 'blob:art',
	pixels,
});

const occasions = [
	{ id: 'o1', name: { en: 'Durga Puja', bn: 'দুর্গাপুজো' } },
	{ id: 'o2', name: { en: 'Wedding' } },
	{ id: 'o3', name: {} },
] as unknown as GiftCardOccasion[];

const design = {
	id: 'd1',
	occasionId: 'o2',
	name: { en: 'Wedding 2' },
	textTone: 'dark',
	live: false,
	art: { sizes: [] },
	updatedAt: '2027-01-01T04:30:00.000Z',
} as unknown as GiftCardDesign;

function render(languages?: string[]) {
	TestBed.resetTestingModule();
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const gateway = {
		addDesign: vi.fn(() => of({ id: 'd9' })),
		saveDesign: vi.fn(() => of({ id: 'd1' })),
		storeArt: vi.fn(async () => 'k'),
	};
	const reader = { read: vi.fn(async () => reading()), template: vi.fn(async () => new Blob(['png'])) };
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	queries.setQueryData(['brand'], NO_BRAND);
	TestBed.configureTestingModule({
		imports: [
			DesignPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: GIFT_CARD_REFUSALS.en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			// The card preview reads the Brand Kit's logo (gift card face brief, 11 Dec 2026).
			provideTanStackQuery(queries),
			{ provide: BrandGateway, useValue: { brand: () => of(NO_BRAND) } },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: GiftCardsGateway, useValue: gateway },
			{ provide: ArtReader, useValue: reader },
			...(languages ? [{ provide: ActiveLanguages, useValue: { list: () => languages } }] : []),
		],
	});
	const fixture = TestBed.createComponent(DesignPopup);
	fixture.detectChanges();
	const file = new File(['png'], 'durga.png', { type: 'image/png' });
	return {
		fixture,
		popup: fixture.componentInstance,
		el: fixture.nativeElement as HTMLElement,
		modal,
		gateway,
		reader,
		file,
	};
}

describe('Add a design', () => {
	beforeAll(() => {
		Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:template'), revokeObjectURL: vi.fn() });
	});

	it('opens on the occasion it is added to, or on the design being changed', () => {
		const { popup } = render();
		popup.prepare(occasions, 'o1', null);
		expect([popup.occasionId(), popup.tone(), popup.live(), popup.occasionName()]).toEqual([
			'o1',
			'light',
			true,
			'Durga Puja',
		]);
		popup.language.set('bn');
		expect(popup.occasionName()).toBe('দুর্গাপুজো');
		popup.prepare(occasions, 'o1', design);
		expect([popup.occasionId(), popup.tone(), popup.live(), popup.occasionName()]).toEqual([
			'o2',
			'dark',
			false,
			'Wedding',
		]);
		popup.language.set('en');
		expect(popup.name()).toBe('Wedding 2');
		popup.occasionId.set('o3');
		expect(popup.occasionName()).toBe('');
		popup.occasionId.set('gone');
		expect(popup.occasionName()).toBe('');
		expect(popup.languageName('en')).toBe('English');
	});

	it('starts on English when the shop lists no languages', () => {
		expect(render([]).popup.language()).toBe('en');
	});

	it('checks a chosen picture at once and suggests the text colour', async () => {
		const { popup, reader, file, fixture, el } = render();
		popup.prepare(occasions, 'o1', null);
		expect(popup.ready()).toBe(false);
		await popup.choose(undefined);
		expect(reader.read).not.toHaveBeenCalled();
		popup.tone.set('dark');
		await popup.choose(file);
		expect(popup.tone()).toBe('light');
		expect(popup.ready()).toBe(true);
		expect(popup.sizeLine()).toBe('gd_check_size_ok');
		expect(popup.kindLine()).toBe('gd_check_kind_ok');
		expect(popup.leftLine()).toBe('gd_check_left_ok');
		fixture.detectChanges();
		expect(el.textContent).toContain('gd_check_size_ok');
		popup.busy.set(true);
		expect(popup.ready()).toBe(false);
	});

	it('gives the plain fix for a wrong picture, with its own figures', async () => {
		const { popup, reader, file } = render();
		popup.prepare(occasions, 'o1', null);
		reader.read.mockResolvedValueOnce(reading({ width: 1600, height: 1200, type: 'image/webp' }, busy));
		await popup.choose(file);
		expect(popup.ready()).toBe(false);
		expect(popup.sizeLine()).toBe('gd_check_size_bad');
		expect(popup.kindLine()).toBe('gd_check_kind_bad');
		expect(popup.leftLine()).toBe('gd_check_left_busy');
		reader.read.mockResolvedValueOnce(reading({ type: 'image/jpeg' }));
		await popup.choose(file);
		expect(popup.kindLine()).toBe('gd_check_kind_ok');
		reader.read.mockRejectedValueOnce(new Error('gift_card_art_unreadable'));
		await popup.choose(file);
		expect(popup.problem()).toBe('gd_check_not_image');
	});

	it('keeps a changed design’s own art when no file is chosen', () => {
		const { popup } = render();
		popup.prepare(occasions, 'o1', design);
		expect(popup.ready()).toBe(true);
		popup.prepare(occasions, 'o1', { ...design, art: null } as unknown as GiftCardDesign);
		expect(popup.ready()).toBe(false);
	});

	it('downloads the template', async () => {
		const { popup, reader } = render();
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
		await popup.template();
		expect(reader.template).toHaveBeenCalled();
		expect(click).toHaveBeenCalled();
		click.mockRestore();
	});

	it('adds a design with its names and art in one save, and changes one keeping its art', async () => {
		const { popup, gateway, modal, file } = render();
		popup.prepare(occasions, 'o1', null);
		popup.setName('  Durga Puja 2 ');
		popup.language.set('bn');
		popup.setName('  ');
		await popup.choose(file);
		await popup.save();
		expect(gateway.addDesign).toHaveBeenCalledWith({
			occasionId: 'o1',
			name: { en: 'Durga Puja 2' },
			textTone: 'light',
			wordsSide: 'left',
			live: true,
			artKey: 'k',
		});
		expect(gateway.storeArt).toHaveBeenCalledWith(file, 'image/png');
		expect(modal.close).toHaveBeenCalledWith({ id: 'd9' });
		const edit = render();
		edit.popup.prepare(occasions, 'o1', design);
		await edit.popup.save();
		expect(edit.gateway.saveDesign).toHaveBeenCalledWith(
			'd1',
			expect.objectContaining({ occasionId: 'o2', wordsSide: 'left', expectedUpdatedAt: design.updatedAt }),
		);
		expect(edit.gateway.storeArt).not.toHaveBeenCalled();
		expect(edit.modal.close).toHaveBeenCalledWith({ id: 'd1' });
	});

	it('changes a design and its picture in one save, and says so when somebody else saved it first', async () => {
		const { popup, gateway, modal, file } = render();
		popup.prepare(occasions, 'o1', design);
		await popup.choose(file);
		const older = { error: { error: { issues: [{ path: 'expectedUpdatedAt', code: 'stale_revision' }] } } };
		gateway.saveDesign.mockReturnValueOnce(throwError(() => older));
		popup.setName('Wedding 3');
		await popup.save();
		const sent = expect.objectContaining({ artKey: 'k', expectedUpdatedAt: design.updatedAt });
		expect(gateway.saveDesign).toHaveBeenCalledExactlyOnceWith('d1', sent);
		expect(popup.problem()).toBe('Someone else saved this first. Reload to see their changes.');
		expect(modal.close).not.toHaveBeenCalled();
		expect([popup.name(), popup.file()]).toEqual(['Wedding 3', file]);
	});

	it('says plainly when the server refuses the picture’s shape, else why it failed', async () => {
		const { popup, gateway, file } = render();
		popup.prepare(occasions, 'o1', null);
		await popup.choose(file);
		const size = { width: 2000, height: 1262, needWidth: 2048, needHeight: 1292 };
		const shape = GIFT_CARD_REFUSALS.en['gd_refused_shape']
			?.replace('{{width}}', '2000')
			.replace('{{height}}', '1262');
		gateway.addDesign.mockReturnValueOnce(throwError(() => refusedGiftCard('wrong_shape', size)));
		await popup.save();
		expect(popup.problem()).toBe(shape);
		gateway.addDesign.mockReturnValueOnce(throwError(() => refusedGiftCard('too_small', size)));
		await popup.save();
		expect(popup.problem()).toBe(shape);
		gateway.addDesign.mockReturnValueOnce(throwError(() => refusedGiftCard('too_large', size)));
		await popup.save();
		expect(popup.problem()).toBe('This picture is too large. Save it smaller and choose it again.');
		gateway.addDesign.mockReturnValueOnce(throwError(() => refusedGiftCard('gift_card_occasion_not_found')));
		await popup.save();
		expect(popup.problem()).toBe('This occasion can’t be found any more. Reload the page.');
		gateway.storeArt.mockRejectedValueOnce(new Error('gift_card_art_upload_failed'));
		await popup.save();
		expect(popup.problem()).toBe('gd_save_failed');
		expect(gateway.addDesign).toHaveBeenCalledTimes(4);
		gateway.addDesign.mockReturnValueOnce(throwError(() => new Error('down')));
		await popup.save();
		expect(popup.problem()).toBe('gd_save_failed');
		expect(popup.busy()).toBe(false);
	});

	it('sends a change again from the copy it saved, when only its picture failed', async () => {
		const { popup, gateway, modal, file } = render();
		popup.prepare(occasions, 'o1', design);
		await popup.choose(file);
		gateway.saveDesign.mockReturnValueOnce(of({ ...design, updatedAt: '2027-01-02T04:30:00.000Z' }));
		gateway.artSave.mockReturnValueOnce(throwError(() => new Error('down')));
		await popup.save();
		expect(popup.problem()).toBe('gd_save_failed');
		await popup.save();
		const again = expect.objectContaining({ expectedUpdatedAt: '2027-01-02T04:30:00.000Z' });
		expect(gateway.saveDesign).toHaveBeenLastCalledWith('d1', again);
		expect(modal.close).toHaveBeenCalledOnce();
	});

	it('keeps a design’s words side, right when it says so (gift card face brief)', async () => {
		const { popup, gateway } = render();
		popup.prepare(occasions, 'o1', { ...design, wordsSide: 'right' } as GiftCardDesign);
		expect(popup.side()).toBe('right');
		await popup.save();
		expect(gateway.saveDesign).toHaveBeenCalledWith('d1', expect.objectContaining({ wordsSide: 'right' }));
		popup.prepare(occasions, 'o1', null);
		expect(popup.side()).toBe('left');
	});

	it('lists the occasions for the search-select in the form’s language, and takes the one picked', () => {
		const { popup } = render();
		popup.prepare(occasions, 'o1', null);
		expect(popup.occasionData()).toEqual([
			{ value: 'o1', label: 'Durga Puja' },
			{ value: 'o2', label: 'Wedding' },
			{ value: 'o3', label: '' },
		]);
		popup.language.set('bn');
		expect(popup.occasionData()[0]).toEqual({ value: 'o1', label: 'দুর্গাপুজো' });
		expect(popup.occasionData()[1]).toEqual({ value: 'o2', label: 'Wedding' });
		popup.pickOccasion({ value: 'o2' } as never);
		expect(popup.occasionId()).toBe('o2');
		popup.pickOccasion({ value: null } as never);
		popup.pickOccasion({ value: undefined } as never);
		expect(popup.occasionId()).toBe('o2');
	});
});
