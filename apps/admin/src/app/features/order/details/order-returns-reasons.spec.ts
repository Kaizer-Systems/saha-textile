import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderReturnsCard } from './order-returns';

/** Who may do what on the returns card, an order from abroad, and pieces that come back only for some reasons. */

const row = (lineId: string, over: Record<string, unknown> = {}) => ({
	lineId,
	sku: `SKU-${lineId}`,
	title: `Saree ${lineId}`,
	bought: 2,
	returnedBefore: 0,
	unit: 'PCS',
	returnable: true,
	categoryName: null,
	unitPriceINR: 1_000,
	...over,
});

async function card(options: { permissions?: string[]; view?: Record<string, unknown>; lang?: string } = {}) {
	const view = {
		returnable: [],
		parcels: [],
		returns: [],
		creditNotes: [],
		debitNotes: [],
		documents: [],
		...options.view,
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: ReturnsGateway, useValue: { view: () => of(view) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: signal(options.permissions ?? []) } },
			{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, getActiveLang: () => options.lang ?? 'en' },
			},
		],
	});
	TestBed.overrideComponent(OrderReturnsCard, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OrderReturnsCard);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.detectChanges();
	await vi.waitFor(() => expect(fixture.componentInstance.view.data()).toBeTruthy());
	return fixture.componentInstance;
}

describe('who may do what on the returns card (23 Dec 2026)', () => {
	it('asks each action’s own permission, and cancelling pieces also Give money back', async () => {
		const may = async (...permissions: string[]) => {
			const c = await card({ permissions });
			return [c.canReturn(), c.canAdjust(), c.canShip(), c.canCancelPieces()];
		};
		expect(await may('order.return')).toEqual([true, false, false, false]);
		expect(await may('order.adjust', 'order.ship')).toEqual([false, true, true, false]);
		expect(await may('order.cancel')).toEqual([false, false, false, false]);
		expect(await may('order.cancel', 'refund.action')).toEqual([false, false, false, true]);
		expect(await may('order.edit')).toEqual([false, false, false, false]);
	});
});

describe('an order delivered abroad', () => {
	it('names both countries in the reader’s language when returns from abroad are not taken', async () => {
		const noReturnFromAbroad = { deliveryCountry: 'GB', homeCountry: 'IN' };
		expect((await card({ view: { noReturnFromAbroad } })).fromAbroad()).toEqual({
			country: 'United Kingdom',
			home: 'India',
		});
		expect((await card({ view: { noReturnFromAbroad }, lang: 'bn' })).fromAbroad()?.home).toBe('ভারত');
		expect((await card()).fromAbroad()).toBeNull();
	});
});

describe('the reason for a return', () => {
	it('lets go of the pieces that can’t come back for the new reason, and of what was typed for them', async () => {
		const c = await card({
			view: { returnable: [row('a'), row('sari', { returnable: false }), row('gone', { returnedBefore: 2 })] },
		});
		const [a, sari, gone] = c.returnRows() as [never, never, never];
		// Damaged on arrival: a piece the shop doesn't take back otherwise comes back too; one returned before can't again.
		expect([c.canPick(a), c.canPick(sari), c.canPick(gone)]).toEqual([true, true, false]);
		c.setQuantity('a', 2);
		c.setQuantity('sari', 1);
		c.setReason('changed_mind' as never);
		expect(c.reason()).toBe('changed_mind');
		expect([c.canPick(a), c.canPick(sari)]).toEqual([true, false]);
		expect([c.quantities(), c.nowTyped()]).toEqual([{ a: 2 }, { a: 2 }]);
	});
});

describe('a day on the card', () => {
	it('is written as the brief writes it, and is empty while there is none', async () => {
		const c = await card();
		expect([c.day('2026-11-28'), c.day(null)]).toEqual(['28 Nov 2026', '']);
	});
});
