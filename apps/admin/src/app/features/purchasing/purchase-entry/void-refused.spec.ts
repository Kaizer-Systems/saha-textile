import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { PURCHASE_REFUSALS } from '@core/purchasing/purchase-refusals.testing';

import { VoidRefused } from './void-refused';

/** p12 names each item of an entry that can't be voided and says what became of its pieces (S63). */
describe('an entry that can’t be voided', () => {
	it.each([
		['en', ['2.5 m sold, 1.0 m returned', '1 in a paid checkout, 3 at another location', '']],
		['bn', ['2.5 মি. বিক্রি হয়েছে, 1.0 মি. ফেরত গেছে', '1 টাকা দেওয়া চেকআউটে আছে, 3 অন্য লোকেশনে আছে', '']],
	] as const)('says how many pieces sold, wait in a checkout, went back or moved: %s', async (lang, said) => {
		TestBed.configureTestingModule({
			imports: [
				VoidRefused,
				TranslocoTestingModule.forRoot({
					langs: PURCHASE_REFUSALS,
					translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
					preloadLangs: true,
				}),
			],
			providers: [{ provide: NgbActiveModal, useValue: { dismiss: vi.fn(), close: vi.fn() } }],
		});
		const fixture = TestBed.createComponent(VoidRefused);
		const moved = (target: string, params?: Record<string, string | number>) => ({
			code: 'void_stock_moved',
			message: 'In English',
			target,
			...(params ? { params } : {}),
		});
		fixture.componentInstance.start([
			moved('FAB-1', { soldBy: 'metre', soldQty: 25, reservedQty: 0, returnedQty: 10, elsewhereQty: 0 }),
			moved('SAR-1', { soldBy: 'piece', soldQty: 0, reservedQty: 1, returnedQty: 0, elsewhereQty: 3 }),
			moved('SAR-2'),
		]);
		await fixture.whenStable();
		const cells = [...fixture.nativeElement.querySelectorAll('td')].map((cell) => cell.textContent.trim());
		expect(cells).toEqual(['FAB-1', said[0], 'SAR-1', said[1], 'SAR-2', said[2]]);
	});
});
