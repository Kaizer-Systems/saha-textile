import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';

import { AdjustPopup } from './adjust-popup';

import type { StockListRow } from '@saha-textile/contracts';

/** Adjust stock when the pieces already held could not be read: said, never the same as none held. */

const hold = { id: 'hold_1', quantity: 2, reason: 'photoshoot', note: '', since: '2026-11-01' };

describe('the held pieces in Adjust stock', () => {
	it('says when they could not be read, and lists them once they are', async () => {
		const holdsOf = vi
			.fn()
			.mockReturnValueOnce(throwError(() => new Error('down')))
			.mockReturnValueOnce(of([hold]));
		TestBed.configureTestingModule({
			imports: [
				AdjustPopup,
				TranslocoTestingModule.forRoot({
					langs: { en: {} },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				{ provide: StockGateway, useValue: { holdsOf } },
				{ provide: AuthStore, useValue: { permissions: () => ['stock.adjust', 'stock.hold'] } },
				{ provide: NgbModal, useValue: {} },
				{ provide: NgbActiveModal, useValue: {} },
			],
		});
		const fixture = TestBed.createComponent(AdjustPopup);
		const popup = fixture.componentInstance;
		const shown = () => {
			fixture.detectChanges();
			const root = fixture.nativeElement as HTMLElement;
			return [!!root.querySelector('#adjust_hold'), !!root.querySelector('#adjust_holds_unread')];
		};
		const row = { variantId: 'v1', title: 'Kantha saree', sku: 'KAN-1', soldBy: 'piece', heldBy: [] };
		await popup.start(row as unknown as StockListRow, { action: 'release', locationId: 'loc_kol' });
		expect(shown()).toEqual([false, true]);
		popup.setAction('remove');
		expect(shown()).toEqual([false, true]);
		// Adding or holding pieces asks nothing of the holds.
		popup.setAction('add');
		expect(shown()).toEqual([false, false]);
		popup.setAction('release');
		await popup.setWhere(null);
		expect(shown()).toEqual([true, false]);
	});
});
