import type { CdkDragDrop } from '@angular/cdk/drag-drop';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { GIFT_CARD_REFUSALS, refusedGiftCard } from '@core/gift-cards/gift-card-refusals.testing';
import { GIFT_CARD_KEYS, GiftCardsGateway } from '@core/gift-cards/gift-cards.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { BulkDesignsPopup } from './bulk-designs-popup';
import { DesignPopup } from './design-popup';
import { GiftCardProduct } from './gift-card-product';
import { OccasionPopup } from './occasion-popup';

import type { AdminGiftCardDesigns, GiftCardDesign, GiftCardOccasion } from '@saha-textile/contracts';

/** Products › Gift card (picture gh-admin-occasions): occasions to order, open and edit, and the designs under each. */

const occasion = (id: string, more: Partial<GiftCardOccasion> = {}): GiftCardOccasion =>
	({
		id,
		name: { en: id, bn: `${id} বাংলা` },
		kind: 'festival',
		season: null,
		live: true,
		updatedAt: '2027-01-01T04:30:00.000Z',
		...more,
	}) as GiftCardOccasion;

const data = (sold: Record<string, number> | null = { durga: 38 }): AdminGiftCardDesigns =>
	({
		occasions: [
			occasion('durga', { season: { from: '2026-09-15', to: '2026-10-25', everyYear: true } }),
			occasion('birthday', { kind: 'life_event', name: { en: 'Birthday' } }),
			occasion('wedding', { kind: 'life_event' }),
		],
		designs: [
			{ id: 'd1', occasionId: 'durga', textTone: 'light', art: null },
			{ id: 'd2', occasionId: 'durga', textTone: 'dark', art: { sizes: [] } },
			{ id: 'd3', occasionId: 'wedding', textTone: 'light', art: null },
		],
		...(sold ? { sold } : {}),
	}) as unknown as AdminGiftCardDesigns;

const drop = (previousIndex: number, currentIndex: number) => ({ previousIndex, currentIndex }) as CdkDragDrop<never>;

async function render(granted = ['product.index', 'product.edit'], designs: AdminGiftCardDesigns | null = data()) {
	TestBed.resetTestingModule();
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
	if (designs) queries.setQueryData(GIFT_CARD_KEYS.designs, designs);
	vi.spyOn(queries, 'invalidateQueries').mockResolvedValue(undefined);
	const instance = { edit: vi.fn(), prepare: vi.fn(), occasions: signal<readonly GiftCardOccasion[]>([]) };
	const ref = { componentInstance: instance, result: Promise.resolve<unknown>(true) };
	const modals = { open: vi.fn(() => ref) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const gateway = {
		orderOccasions: vi.fn(() => of(undefined)),
		orderDesigns: vi.fn(() => of(undefined)),
		saveOccasion: vi.fn(() => of({})),
	};
	TestBed.configureTestingModule({
		imports: [
			GiftCardProduct,
			TranslocoTestingModule.forRoot({
				langs: { en: GIFT_CARD_REFUSALS.en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideTanStackQuery(queries),
			provideRouter([]),
			{ provide: AuthStore, useValue: { permissions: signal(granted) } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: GiftCardsGateway, useValue: gateway },
		],
	});
	const fixture = TestBed.createComponent(GiftCardProduct);
	fixture.detectChanges();
	await fixture.whenStable();
	fixture.detectChanges();
	const page = fixture.componentInstance;
	return {
		fixture,
		page,
		el: fixture.nativeElement as HTMLElement,
		modals,
		ref,
		instance,
		notifier,
		gateway,
		queries,
	};
}

describe('Products › Gift card', () => {
	it('lists the occasions with their season, designs, sales and Live, counted on the tab', async () => {
		const { page, el } = await render();
		expect(page.canEdit()).toBe(true);
		expect([page.occasionCount(), page.designCount()]).toEqual([3, 3]);
		expect(el.querySelectorAll('#gh_occasions > tbody > tr')).toHaveLength(3);
		const [durga, birthday] = page.occasions();
		expect(page.name(durga as GiftCardOccasion, 'bn')).toBe('durga বাংলা');
		expect(page.name(birthday as GiftCardOccasion, 'bn')).toBe('');
		expect(page.season(durga as GiftCardOccasion)).toBe('gc_season_every_year');
		expect(page.designsOf(durga as GiftCardOccasion).map((d) => d.id)).toEqual(['d1', 'd2']);
		expect(page.sold(durga as GiftCardOccasion)).toBe(38);
		expect(page.sold(birthday as GiftCardOccasion)).toBe(0);
		expect(el.querySelector('#gh_add_occasion')).not.toBeNull();
	});

	it('filters by kind, and opens an occasion to show its designs and the tile that adds one', async () => {
		const { page, el, fixture } = await render();
		page.kind.set('life_event');
		expect(page.occasions().map((o) => o.id)).toEqual(['birthday', 'wedding']);
		page.kind.set('');
		const durga = page.occasions()[0] as GiftCardOccasion;
		page.toggle(durga);
		expect(page.isOpen(durga)).toBe(true);
		fixture.detectChanges();
		expect(el.querySelectorAll('.gh-thumb')).toHaveLength(2);
		expect(el.querySelector('#gh_add_design_durga')).not.toBeNull();
		page.toggle(durga);
		expect(page.isOpen(durga)).toBe(false);
	});

	it('shows read-only rows to someone who may not change products', async () => {
		const { page, el, fixture } = await render(['product.index']);
		expect(page.canEdit()).toBe(false);
		page.toggle(page.occasions()[0] as GiftCardOccasion);
		fixture.detectChanges();
		expect(el.querySelector('#gh_add_occasion')).toBeNull();
		expect(el.querySelector('#gh_edit_durga')).toBeNull();
		expect(el.querySelector('#gh_add_design_durga')).toBeNull();
	});

	it('reads as empty before the list arrives', async () => {
		const { page, gateway } = await render(undefined, null);
		const none = occasion('none');
		expect([page.occasions(), page.occasionCount(), page.designCount()]).toEqual([[], 0, 0]);
		expect(page.designsOf(none)).toEqual([]);
		expect(page.sold(none)).toBe(0);
		await page.dropOccasion(drop(0, 0));
		await page.setLive(none, true);
		expect(gateway.saveOccasion).toHaveBeenCalledWith('none', expect.objectContaining({ live: true }));
		await page.editDesign(none, null);
		await page.bulk();
	});

	it('keeps a dragged order at once and reads the list again', async () => {
		const { page, gateway, queries } = await render(undefined, data(null));
		expect(page.sold(page.occasions()[0] as GiftCardOccasion)).toBe(0);
		const dropped = page.dropOccasion(drop(2, 0));
		expect(page.occasions().map((o) => o.id)).toEqual(['wedding', 'durga', 'birthday']);
		await dropped;
		expect(gateway.orderOccasions).toHaveBeenCalledWith(
			['wedding', 'durga', 'birthday'],
			['durga', 'birthday', 'wedding'],
		);
		expect(queries.invalidateQueries).toHaveBeenCalledWith({ queryKey: GIFT_CARD_KEYS.designs });
		// Read again, the list's own order shows (here the stand-in server kept the old one).
		expect(page.occasions().map((o) => o.id)).toEqual(['durga', 'birthday', 'wedding']);
		await page.dropDesign(page.occasions()[0] as GiftCardOccasion, drop(1, 0));
		expect(gateway.orderDesigns).toHaveBeenCalledWith(['d2', 'd1'], ['d1', 'd2']);
	});

	it('saves two orders dragged at once one after the other, each over the one before it', async () => {
		const { page, gateway } = await render();
		const first = page.dropOccasion(drop(2, 0));
		const second = page.dropOccasion(drop(0, 1));
		expect(page.occasions().map((o) => o.id)).toEqual(['durga', 'wedding', 'birthday']);
		await first;
		expect(page.occasions().map((o) => o.id)).toEqual(['durga', 'wedding', 'birthday']);
		await second;
		expect(gateway.orderOccasions.mock.calls).toEqual([
			[
				['wedding', 'durga', 'birthday'],
				['durga', 'birthday', 'wedding'],
			],
			[
				['durga', 'wedding', 'birthday'],
				['wedding', 'durga', 'birthday'],
			],
		]);
	});

	it('shows the list’s own order again when a dragged one is refused, and says why', async () => {
		const { page, gateway, notifier } = await render();
		gateway.orderOccasions.mockReturnValueOnce(throwError(() => refusedGiftCard('stale_revision')));
		await page.dropOccasion(drop(2, 0));
		expect(page.occasions().map((o) => o.id)).toEqual(['durga', 'birthday', 'wedding']);
		expect(notifier.showError).toHaveBeenCalledWith('Someone else saved this first. Reload to see their changes.');
	});

	it('switches an occasion’s Live, and says why when that fails', async () => {
		const { page, gateway, notifier } = await render();
		const durga = page.occasions()[0] as GiftCardOccasion;
		await page.setLive(durga, false);
		expect(gateway.saveOccasion).toHaveBeenCalledWith('durga', {
			name: durga.name,
			kind: 'festival',
			season: durga.season,
			live: false,
			expectedUpdatedAt: durga.updatedAt,
		});
		gateway.saveOccasion.mockReturnValueOnce(throwError(() => new Error('down')));
		await page.setLive(durga, true);
		expect(notifier.showError).toHaveBeenCalledWith('gh_save_failed');
		gateway.saveOccasion.mockReturnValueOnce(throwError(() => refusedGiftCard('gift_card_occasion_not_found')));
		await page.setLive(durga, true);
		expect(notifier.showError).toHaveBeenLastCalledWith('This occasion can’t be found any more. Reload the page.');
	});

	it('adds or edits an occasion, adds or changes a design, and adds several, reading again after each', async () => {
		const { page, modals, ref, instance, queries } = await render();
		const durga = page.occasions()[0] as GiftCardOccasion;
		await page.editOccasion(null);
		expect(modals.open).toHaveBeenLastCalledWith(OccasionPopup, { centered: true });
		expect(instance.edit).not.toHaveBeenCalled();
		await page.editOccasion(durga);
		expect(instance.edit).toHaveBeenCalledWith(durga);
		const design = page.designsOf(durga)[0] as GiftCardDesign;
		await page.editDesign(durga, design);
		expect(modals.open).toHaveBeenLastCalledWith(DesignPopup, { centered: true, size: 'xl' });
		expect(instance.prepare).toHaveBeenCalledWith(page.data.data()?.occasions, 'durga', design);
		await page.bulk();
		expect(modals.open).toHaveBeenLastCalledWith(BulkDesignsPopup, { centered: true, size: 'lg' });
		expect(instance.occasions()).toHaveLength(3);
		expect(queries.invalidateQueries).toHaveBeenCalledTimes(4);
		ref.result = Promise.reject(new Error('dismissed'));
		await page.editOccasion(null);
		await page.editDesign(durga, null);
		await page.bulk();
		ref.result = Promise.resolve(false);
		await page.bulk();
		expect(queries.invalidateQueries).toHaveBeenCalledTimes(4);
	});
});
