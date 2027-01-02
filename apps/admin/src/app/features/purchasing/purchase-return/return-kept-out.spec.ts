import { signal, type Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { ReturnForm } from './return-form';
import { ReturnView, returnStep } from './return-view';
import { ReturnWriteOffPopup } from './return-write-off-popup';
import { returnNumberWords, returnStatus } from '../shared/purchasing-labels';

import type { PurchaseReturn } from '@saha-textile/contracts';

/** Returns the goods check made: pieces kept out of stock, whose supplier may never take them back. */

const doc = signal<unknown>(undefined);
vi.mock('../shared/purchase-places', async (original) => {
	const real = await original<typeof import('../shared/purchase-places')>();
	const { signal: make } = await import('@angular/core');
	return { ...real, injectPurchasePlaces: () => real.purchasePlacesFrom(make([]), make(null)) };
});
vi.mock('@tanstack/angular-query-experimental', async (original) => ({
	...(await original<typeof import('@tanstack/angular-query-experimental')>()),
	injectQuery: () => ({ data: doc }),
}));

const checked = (over: object = {}) =>
	({
		id: 'pr_1',
		number: null,
		kind: 'return_goods',
		status: 'draft',
		reason: 'damaged_on_arrival',
		origin: 'goods_check',
		purchaseEntryId: 'pe_1',
		locationId: 'loc_1',
		noteToSupplier: null,
		photoAssetIds: [],
		holdId: null,
		lines: [
			{ entryLineId: 'l1', quantity: 2, soldBy: 'piece' },
			{ entryLineId: 'l2', quantity: 25, soldBy: 'metre' },
		],
		totalINR: 1000,
		settledINR: 0,
		settlements: [],
		version: 1,
		...over,
	}) as unknown as PurchaseReturn;
const free = (entryLineId: string, over: object = {}) => ({
	entryLineId,
	soldBy: 'piece',
	freeToReturn: 0,
	unitCostINR: 100,
	gstRatePct: 5,
	...over,
});

function open<T>(type: Type<T>, gateway: object, answers: unknown[] = [], route: { id?: string; query?: object } = {}) {
	const instance = { start: vi.fn(async () => undefined) };
	const modals = {
		open: vi.fn(() => {
			const answer = answers.shift();
			return {
				componentInstance: instance,
				result: answer ? Promise.resolve(answer) : Promise.reject(new Error('closed')),
			};
		}),
	};
	const toasts = { showSuccess: vi.fn(), showError: vi.fn() };
	const client = { invalidateQueries: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{
				provide: ActivatedRoute,
				useValue: {
					snapshot: {
						paramMap: convertToParamMap(route.id ? { id: route.id } : {}),
						queryParamMap: convertToParamMap(route.query ?? {}),
					},
				},
			},
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: QueryClient, useValue: client },
			{ provide: NotificationService, useValue: toasts },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key, getActiveLang: () => 'en' } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NgbActiveModal, useValue: {} },
		],
	});
	TestBed.overrideComponent(type, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(type);
	TestBed.tick();
	return { page: fixture.componentInstance, modals, instance, toasts, client };
}
const settle = () => new Promise((done) => setTimeout(done, 0));

describe('a return the supplier will not take back', () => {
	it('is written off, or the write-off undone, and the page is read again', async () => {
		doc.set(checked());
		const { page, modals, instance, toasts, client } = open(ReturnView, {}, [
			checked({ status: 'cancelled', writeOff: { reason: 'refused' } }),
			checked(),
		]);
		await page.writeOff();
		expect(modals.open).toHaveBeenCalledWith(ReturnWriteOffPopup, { centered: true, size: 'lg' });
		expect(instance.start).toHaveBeenCalledWith(checked());
		expect(toasts.showSuccess).toHaveBeenLastCalledWith('pr_done_written_off');
		await page.writeOff();
		expect(toasts.showSuccess).toHaveBeenLastCalledWith('pr_done_write_off_undone');
		expect(client.invalidateQueries).toHaveBeenCalledTimes(6);
		// Closed without an answer, or before the return is read: nothing changes.
		await page.writeOff();
		doc.set(undefined);
		await page.writeOff();
		expect([modals.open.mock.calls.length, toasts.showSuccess.mock.calls.length]).toEqual([3, 2]);
	});

	it('stays on Draft and says it was never sent, with its own pill', () => {
		const writtenOff = checked({ status: 'cancelled', writeOff: { reason: 'refused' } });
		expect(returnStep(writtenOff)).toBe(0);
		expect(returnStep(checked({ ...writtenOff, cancellation: { how: 'came_back' } }))).toBe(1);
		expect(returnStatus(writtenOff, (key) => key)).toEqual({ pill: 'danger', label: 'pr_status_written_off' });
		expect(returnNumberWords(writtenOff)).toBe('pr_never_sent');
		expect(returnNumberWords(checked())).toBe('pr_number_on_sending');
		expect(returnNumberWords(checked({ kind: 'short_supply' }))).toBe('pr_no_goods_to_send');
	});

	it('puts nothing back in stock when cancelled, unlike goods that had been in stock', () => {
		const { page } = open(ReturnView, {});
		expect(page.stockBack(checked())).toBe(0);
		expect(page.stockBack(checked({ kind: 'short_supply', origin: 'manual' }))).toBe(0);
		// Two pieces, and one length of fabric.
		expect(page.stockBack(checked({ origin: 'manual' }))).toBe(3);
	});
});

describe('the draft return the goods check made, opened to edit', () => {
	const gateway = (draft: PurchaseReturn, lines: unknown[]) => ({
		returnDoc: vi.fn(() => of(draft)),
		entry: vi.fn(() => of({ id: 'pe_1', taxType: 'intra_state', locationId: 'loc_1' })),
		returnable: vi.fn(() => of(lines)),
		returnsForEntry: vi.fn(() => of([])),
	});

	it('keeps its own pieces, whatever stock has free, and offers only reasons for goods that arrived', async () => {
		const lines = [free('l1'), free('l2', { soldBy: 'metre' }), free('l3', { freeToReturn: 9 })];
		const { page } = open(ReturnForm, gateway(checked(), lines), [], { id: 'pr_1' });
		expect([page.checked(), page.reasons().includes('short_supplied')]).toEqual([false, true]);
		await settle();
		expect(page.checked()).toBe(true);
		expect(page.rows().map((row) => [row.line.entryLineId, row.line.freeToReturn, row.quantity])).toEqual([
			['l1', 2, '2'],
			['l2', 25, '2.5'],
		]);
		expect([page.reasons().includes('short_supplied'), page.reasons().includes('damaged_on_arrival')]).toEqual([
			false,
			true,
		]);
		// Its own draft is not a draft to be warned about.
		expect([page.checkDrafts(), page.canSave()]).toEqual([[], true]);
	});

	it('asks about the check’s drafts when a new return says the same pieces arrived damaged', async () => {
		const lines = [
			free('l1', { freeToReturn: 3, keptOutAtCheck: { draftReturnId: 'pr_7' } }),
			free('l2', { freeToReturn: 3, keptOutAtCheck: { draftReturnId: 'pr_7' } }),
			free('l3', { freeToReturn: 3, keptOutAtCheck: null }),
		];
		const { page } = open(ReturnForm, gateway(checked(), lines), [], {
			query: { entry: 'pe_1', reason: 'damaged_on_arrival' },
		});
		await settle();
		expect(page.checkDrafts()).toEqual([]);
		for (const index of [0, 1, 2]) page.setQuantity(index, '1');
		expect([page.checkDrafts(), page.draftsSeen(), page.canSave()]).toEqual([['pr_7'], false, false]);
		page.seenDrafts.set(['pr_7']);
		expect([page.draftsSeen(), page.canSave()]).toEqual([true, true]);
		await page.setReason('quality_after_accepting');
		expect(page.checkDrafts()).toEqual([]);
	});
});
