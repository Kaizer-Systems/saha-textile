import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { OrderShipsFromCard } from './order-ships-from';

/** Assign location while the order moves on elsewhere (OA-05): nothing closes under a save, and a closed order shuts it. */

const view = {
	current: 'loc_bar',
	revision: 2,
	split: false,
	splitByHand: false,
	open: true,
	locations: [
		{ id: 'loc_bar', name: 'Barasat warehouse' },
		{ id: 'loc_mad', name: 'Madhyamgram shop' },
	],
	lines: [{ lineId: 'a', sku: 'SKU-a', title: 'a', quantity: 1, free: { loc_bar: 4 }, goesFrom: 'loc_bar' }],
	candidates: [],
	suggestion: null,
	afterTransfer: null,
};

async function opened() {
	let now: object = view;
	const http = { get: vi.fn(() => of(now)), post: vi.fn(() => of<unknown>({})) };
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const modalRef = { close: vi.fn() };
	const open = vi.fn((_template: unknown, _options: { beforeDismiss: () => boolean }) => modalRef);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: HttpClient, useValue: http },
			{ provide: NgbModal, useValue: { open } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			{ provide: AuthStore, useValue: { permissions: () => ['order.edit'] } },
		],
	});
	TestBed.overrideComponent(OrderShipsFromCard, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OrderShipsFromCard);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.detectChanges();
	const card = fixture.componentInstance;
	await vi.waitFor(() => expect(card.view.data()).toBeDefined());
	card.open({} as never);
	const mayDismiss = () => open.mock.calls[0]?.[1].beforeDismiss();
	return { card, http, notifier, modalRef, mayDismiss, becomes: (next: object) => (now = next) };
}

describe('Assign location', () => {
	it('stays open under Esc and a click outside while its save is on its way', async () => {
		const { card, http, modalRef, mayDismiss } = await opened();
		expect(mayDismiss()).toBe(true);
		const answer = new Subject<unknown>();
		http.post.mockReturnValueOnce(answer);
		card.choice.set('loc_mad');
		const saved = card.assign();
		expect(mayDismiss()).toBe(false);
		answer.next({});
		answer.complete();
		await saved;
		expect([mayDismiss(), modalRef.close.mock.calls.length]).toEqual([true, 1]);
	});

	it('closes when the order was closed meanwhile, and says so', async () => {
		const { card, http, notifier, modalRef, becomes } = await opened();
		// The order page reads itself again while the pop-up is open, and finds the order closed.
		becomes({ ...view, open: false, revision: 3 });
		await card.view.refetch();
		await vi.waitFor(() => expect(card.view.data()?.open).toBe(false));
		http.post.mockReturnValueOnce(
			throwError(() => ({ error: { error: { issues: [{ code: 'ships_from_closed' }] } } })),
		);
		card.choice.set('loc_mad');
		await card.assign();
		expect(notifier.showError).toHaveBeenCalledWith('ships_from_closed');
		expect([modalRef.close.mock.calls.length, card.saving()]).toEqual([1, false]);
	});
});
