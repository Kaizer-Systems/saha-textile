import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PURCHASE_REFUSALS, refusedPurchase } from '@core/purchasing/purchase-refusals.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { ReturnWriteOffPopup } from '@features/purchasing/purchase-return/return-write-off-popup';
import { ReasonPopup } from '@features/purchasing/shared/reason-popup';

import { AdjustPopup } from './adjust-popup';
import { CountPage } from './count-page';

/** A stock step refused is said on its own screen in the reader's language, with the figures it was refused for (S63). */

function mount<T>(component: Type<T>, lang: 'en' | 'bn', gateway: object, modals: object = {}) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: PURCHASE_REFUSALS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: StockGateway, useValue: { places: () => of([]), ...gateway } },
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: NgbModal, useValue: modals },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(['stock.adjust', 'stock.approve']) } },
			{ provide: ActivatedRoute, useValue: { snapshot: { paramMap: convertToParamMap({ id: 'cnt_1' }) } } },
		],
	});
	TestBed.overrideComponent(component, { set: { imports: [], template: '' } });
	return TestBed.createComponent(component).componentInstance;
}
const refuse = (...args: Parameters<typeof refusedPurchase>) => throwError(() => refusedPurchase(...args));
const row = { variantId: 'v1', sku: 'ST-1', soldBy: 'piece', onHand: 4, free: 1, held: 1 } as never;
const free = { freeQty: 1, reservedQty: 2, soldBy: 'piece' };

describe('why a stock step was refused, on its screen', () => {
	it.each([
		['en', 'Only 1 can come out: paid orders need 2.'],
		['bn', 'মাত্র 1 বের করা যাবে: পেমেন্ট হওয়া অর্ডারে 2 লাগবে।'],
	] as const)('Adjust stock says it before the save, and when the save is refused: %s', async (lang, said) => {
		const popup = mount(AdjustPopup, lang, {
			holdsOf: () => of([]),
			adjust: () => refuse('adjust_orders_need', free),
		});
		const plan = { refusal: 'In English', refusalIssue: { code: 'adjust_orders_need', params: free } };
		expect(popup.whyNot(plan as never)).toBe(said);
		// A plan from an API without the code shows its sentence.
		expect(popup.whyNot({ refusal: 'Not today' } as never)).toBe('Not today');
		await popup.start(row, { locationId: 'loc_1' });
		popup.quantity.set('3');
		popup.note.set('Two stained.');
		await popup.save();
		expect(popup.error()).toBe(said);
	});

	it.each(['en', 'bn'] as const)('Reverse a stock count says it in its own words: %s', async (lang) => {
		let asked: { act: (reason: string) => Promise<unknown> } | undefined;
		const modals = {
			open: () => ({
				componentInstance: { start: (ask: typeof asked) => void (asked = ask) },
				result: Promise.reject(new Error('closed')),
			}),
		};
		const page = mount(CountPage, lang, { reverseCount: () => refuse('stock_moved_meanwhile') }, modals);
		await page.reverse();
		expect(asked).toBeUndefined();
		page.count.set({ id: 'cnt_1', number: 'SC/26-27/000004', lines: [] } as never);
		await page.reverse();
		const popup = mount(ReasonPopup, lang, {});
		popup.start(asked as never);
		popup.reason.set('Counted the wrong shelf');
		await popup.confirm();
		expect(popup.error()).toBe(PURCHASE_REFUSALS[lang]['count_problem_stock_moved_meanwhile']);
	});

	it.each(['en', 'bn'] as const)('Write off the pieces of a return says why it can’t: %s', async (lang) => {
		const its = PURCHASE_REFUSALS[lang];
		const unread = mount(ReturnWriteOffPopup, lang, {
			returnWriteOffChecks: () => refuse('purchase_return_not_found'),
		});
		await unread.start({ id: 'pr_1' } as never);
		expect(unread.problem()).toBe(its['pur_problem_purchase_return_not_found']);
		const popup = mount(ReturnWriteOffPopup, lang, {
			returnWriteOffChecks: () => of({ allowed: true }),
			writeOffReturn: () => refuse('return_claimed_again', { sku: 'SAR-1' }),
		});
		await popup.start({ id: 'pr_1', version: 2, writeOff: null } as never);
		popup.reason.set('The supplier refused');
		await popup.confirm();
		expect(popup.problem()).toBe(its['pr_problem_return_claimed_again']?.replace('{{sku}}', 'SAR-1'));
	});
});
