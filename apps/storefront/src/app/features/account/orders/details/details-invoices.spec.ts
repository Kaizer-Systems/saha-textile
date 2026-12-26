import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute } from '@angular/router';

import { BehaviorSubject, of, Subject, throwError, type Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OrderService } from '@data-access/services/order.service';

import { OrderDetails } from './details';

/** Order to Invoice brief, pictures 6 and 10: pieces that couldn't be sent, and the order's tax invoices to save. */

const order = signal<unknown>(undefined);
vi.mock('@data-access/queries/order.queries', () => ({
	injectMyOrderQuery: () => ({ data: order, isError: () => false }),
}));

const invoice = { id: 'inv_1', number: 'TI/26-27/000012' };

function render(answer: () => Observable<Blob> = () => of(new Blob(['%PDF']))) {
	const invoiceFile = vi.fn((_order: string, _invoice: string) => answer());
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: ActivatedRoute, useValue: { params: new BehaviorSubject({ id: 'ST-1' }) } },
			{ provide: OrderService, useValue: { invoiceFile } },
		],
	});
	TestBed.overrideComponent(OrderDetails, { set: { imports: [], template: '' } });
	return { page: TestBed.createComponent(OrderDetails).componentInstance, invoiceFile };
}

afterEach(() => vi.restoreAllMocks());

/** The browser's own save, watched: which address was made, the name the file gets, and that the address was let go. */
function savesWatched() {
	const saved: Array<{ name: string; address: string }> = [];
	const made = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:invoice');
	const letGo = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
	vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
		saved.push({ name: this.download, address: this.href });
	});
	return { saved, made, letGo };
}

describe('the order’s tax invoices', () => {
	it('saves one as a PDF named by its number, and lets the next be asked', async () => {
		const { saved, made, letGo } = savesWatched();
		const { page, invoiceFile } = render();
		order.set({ orderNumber: 'ST-1', lines: [], parcels: [] });
		await page.download(invoice);
		expect(invoiceFile).toHaveBeenCalledWith('ST-1', 'inv_1');
		expect(saved).toEqual([{ name: 'TI-26-27-000012.pdf', address: 'blob:invoice' }]);
		expect(made).toHaveBeenCalledOnce();
		expect(letGo).toHaveBeenCalledWith('blob:invoice');
		expect([page.downloading(), page.downloadFailed()]).toEqual([null, false]);
	});

	it('asks for one file at a time, its link waiting meanwhile, and for none before the order is there', async () => {
		savesWatched();
		const file = new Subject<Blob>();
		const { page, invoiceFile } = render(() => file);
		order.set(undefined);
		await page.download(invoice);
		expect(invoiceFile).not.toHaveBeenCalled();
		order.set({ orderNumber: 'ST-1', lines: [], parcels: [] });
		const first = page.download(invoice);
		expect(page.downloading()).toBe('inv_1');
		await page.download({ ...invoice, id: 'inv_2' });
		expect(invoiceFile).toHaveBeenCalledOnce();
		file.next(new Blob(['%PDF']));
		file.complete();
		await first;
		expect(page.downloading()).toBeNull();
	});

	it('says a download failed, and clears that when it is tried again', async () => {
		const { saved } = savesWatched();
		let answer: () => Observable<Blob> = () => throwError(() => new Error('offline'));
		const { page } = render(() => answer());
		order.set({ orderNumber: 'ST-1', lines: [], parcels: [] });
		await page.download(invoice);
		expect([page.downloading(), page.downloadFailed(), saved]).toEqual([null, true, []]);
		answer = () => of(new Blob(['%PDF']));
		await page.download(invoice);
		expect([page.downloadFailed(), saved.length]).toEqual([false, 1]);
	});

	it('says the invoices come to what was paid only when they do', () => {
		const { page } = render();
		const paid = { lines: [], parcels: [], currency: 'INR', paid: 4_500, invoicedINR: 4_500, notSent: null };
		order.set(paid);
		expect(page.invoicesAreAllPaid()).toBe(true);
		for (const other of [
			undefined,
			{ ...paid, notSent: { replacedBy: [] } },
			{ ...paid, currency: 'USD' },
			{ ...paid, paid: null, invoicedINR: null },
			{ ...paid, invoicedINR: 4_499.5 },
		]) {
			order.set(other);
			expect(page.invoicesAreAllPaid()).toBe(false);
		}
	});

	it('counts the pieces that go apart from those that couldn’t be sent', () => {
		const { page } = render();
		order.set(undefined);
		expect([page.sentPieces(), page.notSentPieces()]).toEqual([0, 0]);
		order.set({
			pieces: 5,
			parcels: [],
			lines: [
				{ lineId: 'a', trail: [{ part: 'left_out', quantity: 2, total: 0, ofOrdered: 3, reasons: [] }] },
				{ lineId: 'b' },
			],
		});
		expect([page.sentPieces(), page.notSentPieces()]).toEqual([3, 2]);
	});
});
