import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2 } from 'ng-select2-component';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { ReturnForm } from './return-form';

/** The list of posted entries a new purchase return starts from, when it cannot be read. */

vi.mock('../shared/purchase-places', async (original) => {
	const real = await original<typeof import('../shared/purchase-places')>();
	return { ...real, injectPurchasePlaces: () => real.purchasePlacesFrom(signal([]), signal(null)) };
});

describe('the purchase entries a return can start from', () => {
	it('says "could not be read" and not "nothing found" when reading them failed', async () => {
		const entries = vi
			.fn()
			.mockReturnValueOnce(throwError(() => new Error('down')))
			.mockReturnValue(of({ items: [], total: 0 }));
		TestBed.configureTestingModule({
			imports: [
				ReturnForm,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideRouter([]),
				{ provide: PurchasingGateway, useValue: { entries } },
				{ provide: NgbModal, useValue: {} },
				{ provide: NotificationService, useValue: {} },
				{ provide: QueryClient, useValue: {} },
				{
					provide: ActivatedRoute,
					useValue: { snapshot: { paramMap: convertToParamMap({}), queryParamMap: convertToParamMap({}) } },
				},
			],
		});
		TestBed.overrideComponent(ReturnForm, {
			remove: { imports: [Select2] },
			add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
		});
		const fixture = TestBed.createComponent(ReturnForm);
		const said = async () => {
			await fixture.whenStable();
			fixture.detectChanges();
			const list = (fixture.nativeElement as HTMLElement).querySelector('select2#pr_entry');
			return (list as unknown as { noResultMessage: string }).noResultMessage;
		};
		expect(await said()).toBe('list_unread');
		await fixture.componentInstance.searchEntries({ search: 'PE' } as never);
		expect(await said()).toBe('no_data_found');
	});
});
