// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { FeeInvoicePopup } from './fee-invoice-popup';

/** A provider's fee invoice when something it reads fails: said where it is missing, never shown as "none". */

const down = () => throwError(() => new Error('down'));
const supplier = (id: string) => ({ id, legalName: id, stateName: 'West Bengal' });

function setup() {
	const gateway = {
		view: vi.fn(() => of({ rows: [] })),
		chart: vi.fn(() =>
			of({
				groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
				ledgers: [{ id: 'led_hdfc', name: 'HDFC current', groupId: 'g_bank', active: true }],
			}),
		),
		suppliers: vi.fn(({ page }: { page: number }) => of({ items: [supplier(`sup_${page}`)], total: 2 })),
		feeBooked: vi.fn(() => of({ chargesPaise: 100_000, gstPaise: 18_000, payouts: 4 })),
	};
	TestBed.configureTestingModule({
		imports: [
			FeeInvoicePopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
			{ provide: SettlementsGateway, useValue: gateway },
			{ provide: PaymentMethodsGateway, useValue: gateway },
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: gateway },
		],
	});
	const fixture = TestBed.createComponent(FeeInvoicePopup);
	const text = () => (fixture.detectChanges(), (fixture.nativeElement as HTMLElement).textContent ?? '');
	return { popup: fixture.componentInstance, gateway, text };
}

describe('a fee invoice when a read fails', () => {
	it('says the list of providers and banks could not be read in full, and nothing when it could', async () => {
		const { popup, gateway, text } = setup();
		await popup.start();
		expect(text()).not.toContain('popup_list_unread');
		gateway.chart.mockReturnValueOnce(down() as never);
		await popup.start();
		expect(text()).toContain('popup_list_unread');
		gateway.view.mockReturnValueOnce(down() as never);
		await popup.start();
		expect([popup.banks().length, text().includes('popup_list_unread')]).toEqual([1, true]);
	});

	it('shows no suppliers rather than a part of them, says so, and reads them again on the next pick', async () => {
		const { popup, gateway, text } = setup();
		await popup.start();
		gateway.suppliers
			.mockReturnValueOnce(of({ items: [supplier('sup_1')], total: 2 }))
			.mockReturnValueOnce(down() as never);
		await popup.pick('bank:led_hdfc');
		expect([popup.suppliers(), text().includes('popup_list_unread')]).toEqual([[], true]);
		await popup.pick('bank:led_hdfc');
		expect([popup.suppliers().map((one) => one.id), text().includes('popup_list_unread')]).toEqual([
			['sup_1', 'sup_2'],
			false,
		]);
	});

	it('says what our books hold could not be read, instead of showing nothing', async () => {
		const { popup, gateway, text } = setup();
		await popup.start();
		// The month's box fills in its month.
		text();
		gateway.feeBooked.mockReturnValueOnce(down() as never);
		await popup.pick('bank:led_hdfc');
		expect([popup.booked(), text().includes('fee_booked_unread')]).toEqual([null, true]);
		await popup.readBooked();
		expect(text()).not.toContain('fee_booked_unread');
	});
});
