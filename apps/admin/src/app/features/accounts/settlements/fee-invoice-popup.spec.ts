// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter, istDay, monthPlus } from '@saha-textile/core-domain/days';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { FeeInvoicePopup, feeProviders } from './fee-invoice-popup';

import type { PaymentMethodRowView } from '@saha-textile/contracts';

/** Brief 26 revision 10, H8: a provider's monthly fee invoice, line by line, beside what its payouts booked. */

const row = (id: string, kind: string, depth: number, extra: Record<string, unknown> = {}) =>
	({ id, kind, depth, name: { en: id, bn: '' }, merchantId: null, ...extra }) as unknown as PaymentMethodRowView;
const ROWS = [
	row('card', 'card', 0),
	row('pine', 'card', 1, { merchantId: '4471' }),
	row('cod', 'cashOnDelivery', 0),
	row('shiprocket', 'cashOnDelivery', 1),
	row('gateways', 'gateway', 0),
	row('ccavenue', 'gateway', 1, { gateway: 'ccavenue' }),
	row('upi', 'upi', 0),
	row('qr', 'upi', 1),
];
const SUPPLIERS = [
	{ id: 'sup_hdfc', legalName: 'HDFC Bank Ltd', stateName: 'West Bengal' },
	{ id: 'sup_rang', legalName: 'Rang Mahal', stateName: 'West Bengal' },
];
const CHART = {
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
	ledgers: [{ id: 'led_hdfc', name: 'HDFC current', groupId: 'g_bank', active: true }],
};

const TODAY = istDay(new Date());

function setup(
	options: { view?: 'fails'; chart?: 'fails'; booked?: 'fails'; suppliers?: 'fails'; save?: unknown } = {},
) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const settlements = {
		feeBooked: vi.fn(() =>
			options.booked === 'fails'
				? throwError(() => new Error('down'))
				: of({ chargesPaise: 100_000, gstPaise: 18_000, payouts: 4 }),
		),
		saveFeeInvoice: vi.fn(() =>
			options.save ? throwError(() => options.save) : of({ id: 'fi_1', month: '2026-11' }),
		),
	};
	const suppliers = vi.fn(({ page }: { page: number }) =>
		options.suppliers === 'fails'
			? throwError(() => new Error('down'))
			: of({ items: SUPPLIERS.slice(page - 1, page), total: 2 }),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [FeeInvoicePopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			dayRules(TODAY).provider,
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: SettlementsGateway, useValue: settlements },
			{
				provide: PaymentMethodsGateway,
				useValue: {
					view: () => (options.view === 'fails' ? throwError(() => new Error('down')) : of({ rows: ROWS })),
				},
			},
			{ provide: PurchasingGateway, useValue: { suppliers } },
			{
				provide: LedgerGateway,
				useValue: {
					chart: () => (options.chart === 'fails' ? throwError(() => new Error('down')) : of(CHART)),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(FeeInvoicePopup);
	return {
		fixture,
		popup: fixture.componentInstance,
		settlements,
		suppliers,
		modal,
		element: fixture.nativeElement as HTMLElement,
	};
}

describe('a bank’s own invoice', () => {
	it('asks who the bank is, takes every line as taken from the account, and is saved under it', async () => {
		const { fixture, popup, settlements, element } = setup();
		await popup.start();
		fixture.detectChanges();
		// The latest month that is over, or this one on its last day; and today for the invoice's own day.
		expect([popup.month(), popup.date()]).toEqual([monthPlus(dayAfter(TODAY).slice(0, 7), -1), TODAY]);
		await popup.pick('bank:led_hdfc');
		popup.number.set('HDFC/11/9');
		popup.setLine(0, { what: 'NEFT charges', taxable: '1,000', gst: '180' });
		fixture.detectChanges();
		expect(settlements.feeBooked).toHaveBeenCalledWith('bank:led_hdfc', popup.month());
		expect([...element.querySelectorAll('#fee_supplier option')].map((one) => one.textContent?.trim())).toEqual([
			'—',
			'HDFC Bank Ltd · West Bengal',
			'Rang Mahal · West Bengal',
		]);
		expect(element.querySelector('#fee_how_0')).toBeNull();
		expect([popup.difference(), element.textContent?.includes('fee_booked_line_bank')]).toEqual([0, true]);
		popup.setLine(0, { taxable: '900' });
		fixture.detectChanges();
		expect(element.textContent).toContain('fee_difference_bank');
		expect(popup.ready()).toBe(false);
		popup.supplierId.set('sup_hdfc');
		await popup.save();
		expect(settlements.saveFeeInvoice).toHaveBeenCalledWith(
			expect.objectContaining({ methodRowId: 'bank:led_hdfc', supplierId: 'sup_hdfc' }),
		);
	});

	it('reads the suppliers for a bank only, page by page and once', async () => {
		const { fixture, popup, suppliers, settlements } = setup();
		await popup.start();
		fixture.detectChanges();
		await popup.pick('pine');
		expect(settlements.feeBooked).toHaveBeenCalledWith('pine', popup.month());
		expect([suppliers.mock.calls.length, popup.suppliers()]).toEqual([0, []]);
		await popup.pick('bank:led_hdfc');
		expect(suppliers.mock.calls.map(([query]) => query)).toEqual([
			{ filter: 'all', page: 1, pageSize: 100 },
			{ filter: 'all', page: 2, pageSize: 100 },
		]);
		expect(popup.suppliers()).toEqual(SUPPLIERS);
		await popup.pick('bank:led_axis');
		expect([suppliers.mock.calls.length, popup.bank()]).toEqual([2, 'led_axis']);
	});

	it('offers no supplier when they can’t be read, asks again at the next pick, and can’t be saved without one', async () => {
		const { popup, suppliers, settlements } = setup({ suppliers: 'fails' });
		await popup.start();
		await popup.pick('bank:led_hdfc');
		expect([suppliers.mock.calls.length, popup.suppliers()]).toEqual([1, []]);
		popup.number.set('HDFC/11/9');
		popup.setLine(0, { what: 'NEFT charges', taxable: '1,000', gst: '180' });
		await popup.save();
		expect([popup.ready(), settlements.saveFeeInvoice.mock.calls.length]).toEqual([false, 0]);
		await popup.pick('bank:led_hdfc');
		expect(suppliers).toHaveBeenCalledTimes(2);
	});
});

describe('a provider’s monthly fee invoice', () => {
	it('offers the gateways and the providers inside card and courier methods', () => {
		expect(feeProviders(ROWS).map((r) => r.id)).toEqual(['pine', 'shiprocket', 'ccavenue']);
	});

	it('lists the providers and banks, and reads what the month’s payouts booked', async () => {
		const { fixture, popup, settlements, element } = setup();
		await popup.start();
		fixture.detectChanges();
		expect(popup.providers().map((r) => r.id)).toEqual(['pine', 'shiprocket', 'ccavenue']);
		expect(popup.banks().map((b) => b.id)).toEqual(['led_hdfc']);
		expect(element.querySelector('#fee_provider')?.textContent).toContain('MID 4471');
		await popup.readBooked();
		expect([settlements.feeBooked.mock.calls.length, popup.booked()]).toEqual([0, null]);
		popup.methodRowId.set('pine');
		await popup.readBooked();
		expect(settlements.feeBooked).toHaveBeenCalledWith('pine', popup.month());
		popup.setLine(0, { what: 'MDR', taxable: '1,000', gst: '180' });
		fixture.detectChanges();
		expect(popup.difference()).toBe(0);
		expect(element.querySelector('#fee_booked')?.classList.contains('alert-success')).toBe(true);
		popup.setLine(0, { taxable: '1,036' });
		fixture.detectChanges();
		expect(popup.difference()).toBe(3_600);
		expect(element.textContent).toContain('fee_difference_more');
		popup.setLine(0, { taxable: '990', gst: '' });
		fixture.detectChanges();
		expect(popup.difference()).toBe(-19_000);
		expect(element.textContent).toContain('fee_difference_less');
		popup.month.set('');
		await popup.readBooked();
		expect(popup.booked()).toBeNull();
	});

	it('starts with no providers when the payment methods can’t be read, and books nothing when payouts can’t', async () => {
		const down = setup({ view: 'fails', chart: 'fails', booked: 'fails' });
		await down.popup.start();
		expect([down.popup.providers(), down.popup.banks()]).toEqual([[], []]);
		// Nothing booked read: no difference; a line that can't be read yet counts as nothing.
		down.popup.setLine(0, { taxable: 'abc' });
		expect([down.popup.difference(), down.popup.kept()]).toEqual([0, { charges: 0, gst: 0 }]);
		down.popup.methodRowId.set('pine');
		await down.popup.readBooked();
		expect(down.popup.booked()).toBeNull();
	});

	it('is ready with a provider, month, number, date and every line read; a bank only for charges debited from it', async () => {
		const { fixture, popup, settlements, modal, element } = setup();
		await popup.start();
		popup.methodRowId.set('pine');
		popup.number.set(' PL/11/2026 ');
		popup.setLine(0, { what: ' MDR ', taxable: '1,000', gst: '180' });
		expect(popup.ready()).toBe(false);
		// The two days are filled in by their boxes.
		fixture.detectChanges();
		expect(popup.ready()).toBe(true);
		popup.addLine();
		expect(popup.ready()).toBe(false);
		popup.setLine(1, { what: 'Terminal rent', taxable: '500', how: 'debitedFromBank' });
		fixture.detectChanges();
		expect(element.querySelector('#fee_bank_1')).not.toBeNull();
		expect(popup.ready()).toBe(false);
		popup.setLine(1, { bankLedgerId: 'led_hdfc' });
		popup.addLine();
		popup.setLine(2, { what: 'Card machine repair', taxable: '200', gst: 'abc', how: 'toBePaid' });
		expect(popup.ready()).toBe(false);
		popup.setLine(2, { gst: '36' });
		expect(popup.kept()).toEqual({ charges: 100_000, gst: 18_000 });
		await popup.save();
		expect(settlements.saveFeeInvoice).toHaveBeenCalledWith({
			methodRowId: 'pine',
			month: popup.month(),
			number: 'PL/11/2026',
			date: popup.date(),
			lines: [
				{ what: 'MDR', taxableINR: 1_000, gstINR: 180, how: 'keptFromPayouts', bankLedgerId: null },
				{ what: 'Terminal rent', taxableINR: 500, gstINR: 0, how: 'debitedFromBank', bankLedgerId: 'led_hdfc' },
				{ what: 'Card machine repair', taxableINR: 200, gstINR: 36, how: 'toBePaid', bankLedgerId: null },
			],
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'fi_1', month: '2026-11' });
		popup.removeLine(2);
		popup.removeLine(1);
		popup.removeLine(0);
		expect(popup.lines()).toHaveLength(1);
		popup.busy.set(true);
		expect(popup.ready()).toBe(false);
		popup.busy.set(false);
		popup.date.set('');
		expect(popup.ready()).toBe(false);
		await popup.save();
		expect(settlements.saveFeeInvoice).toHaveBeenCalledTimes(1);
	});

	it('says why saving was refused, by the API’s code when it names one', async () => {
		const ready = async (save: unknown) => {
			const made = setup({ save });
			await made.popup.start();
			made.fixture.detectChanges();
			made.popup.methodRowId.set('ccavenue');
			made.popup.number.set('CC-11');
			made.popup.setLine(0, { what: 'Gateway charges', taxable: '50' });
			await made.popup.save();
			return made.popup;
		};
		const coded = await ready({
			error: { error: { issues: [{ code: 'fee_invoice_month_taken', message: 'x' }] } },
		});
		expect(coded.error()).toContain('accounts_problem_fee_invoice_month_taken');
		const plain = await ready(new Error('down'));
		expect(plain.error()).toContain('ord_action_failed');
		expect(plain.busy()).toBe(false);
	});
});
