import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ReturnsGateway } from '@core/accounts/returns.gateway';

import { OrderPapers, moneyPapers } from './order-papers';

import type { OrderDocumentRow } from '@saha-textile/contracts';

/** Order to Invoice brief, picture 17: the Summary lists the order's money papers when there is more than one. */

const doc = (kind: OrderDocumentRow['kind'], number: string, amountINR: number | null, status: string | null = null) =>
	({ kind, id: number, number, date: '2026-12-22', amountINR, status, creditNoteId: null }) as OrderDocumentRow;

function render(documents: OrderDocumentRow[]) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OrderPapers,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: ReturnsGateway, useValue: { view: vi.fn(() => of({ documents })) } },
		],
	});
	const fixture = TestBed.createComponent(OrderPapers);
	fixture.componentRef.setInput('orderId', 'ord_1');
	fixture.detectChanges();
	return fixture;
}

const shown = async (documents: OrderDocumentRow[]) => {
	const fixture = render(documents);
	await vi.waitFor(() => expect(fixture.componentInstance.view.data()).toBeTruthy());
	fixture.detectChanges();
	return [...(fixture.nativeElement as HTMLElement).querySelectorAll('li')]
		.map((li) => [...li.children].map((cell) => cell.textContent?.trim()).join(' '))
		.join(' ');
};

describe('the Summary’s papers (picture 17)', () => {
	it('keeps tax invoices in force and supplementary invoices, nothing else', () => {
		expect(
			moneyPapers([
				doc('taxInvoice', 'TI/26-27/000005', 4600),
				doc('taxInvoice', 'TI/26-27/000001', 900, 'cancelled'),
				doc('deliveryChallan', 'DC/26-27/000001', 2500),
				doc('supplementaryInvoice', 'DN/26-27/000001', 80),
				{ ...doc('taxInvoice', '', null), number: null },
			]),
		).toEqual([
			{ number: 'TI/26-27/000005', amountINR: 4600, invoice: true },
			{ number: 'DN/26-27/000001', amountINR: 80, invoice: false },
			{ number: '', amountINR: 0, invoice: true },
		]);
	});

	it('shows nothing for one paper, “On both papers” for an invoice and its supplementary one', async () => {
		expect(await shown([doc('taxInvoice', 'TI/26-27/000005', 4600)])).toBe('');
		expect(
			await shown([
				doc('taxInvoice', 'TI/26-27/000005', 4600),
				doc('supplementaryInvoice', 'DN/26-27/000001', 80),
			]),
		).toBe('TI/26-27/000005 ₹4,600 DN/26-27/000001 ₹80 ord_papers_both_papers ₹4,680');
	});

	it('says “On both invoices” for two tax invoices, and “all” for more than two', async () => {
		expect(
			await shown([doc('taxInvoice', 'TI/26-27/000003', 2100), doc('taxInvoice', 'TI/26-27/000004', 1800)]),
		).toContain('ord_papers_both_invoices ₹3,900');
		expect(
			await shown([
				doc('taxInvoice', 'TI/26-27/000003', 2100),
				doc('taxInvoice', 'TI/26-27/000004', 1800),
				doc('taxInvoice', 'TI/26-27/000006', 0.1),
			]),
		).toContain('ord_papers_all_invoices ₹3,900.10');
		expect(
			await shown([
				doc('taxInvoice', 'TI/26-27/000003', 2100),
				doc('taxInvoice', 'TI/26-27/000004', 1800),
				doc('supplementaryInvoice', 'DN/26-27/000001', 80),
			]),
		).toContain('ord_papers_all_papers ₹3,980');
	});

	it('waits for the order before asking for its documents', () => {
		const fixture = render([]);
		fixture.componentRef.setInput('orderId', '');
		fixture.detectChanges();
		expect(fixture.componentInstance.papers()).toEqual([]);
	});
});
