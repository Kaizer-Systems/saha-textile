import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { PaymentMethodsGateway } from '@core/accounts/payment-methods.gateway';
import { SettlementsGateway } from '@core/accounts/settlements.gateway';
import { FxGateway } from '@core/fx/fx.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { SettlementImportPopup } from './settlement-import-popup';

import type { PaymentProvider } from '@saha-textile/contracts';

/** Import payout file with the provider picked from Payment methods (brief 26 revision 9, F5). */

const PINE: PaymentProvider = {
	id: 'pm_pine',
	path: ['Pine Labs'],
	merchantId: '4471',
	bankAccountId: 'bank_hdfc',
	machines: [
		{ id: 'pm_plutus1', name: 'Plutus 1', terminalId: '8812' },
		{ id: 'pm_plutus2', name: 'Plutus 2', terminalId: '8813' },
	],
};
const SHIPROCKET: PaymentProvider = {
	id: 'pm_ship',
	path: ['Shiprocket'],
	merchantId: null,
	bankAccountId: null,
	machines: [],
};

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount(providers: Record<string, PaymentProvider[]> = { card: [PINE], cashOnDelivery: [SHIPROCKET] }) {
	TestBed.resetTestingModule();
	const methods = { providers: vi.fn((kind: string) => of({ providers: providers[kind] ?? [] })) };
	const settlements = { preview: vi.fn(() => of({ payouts: [] })) };
	TestBed.configureTestingModule({
		imports: [
			SettlementImportPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideTanStackQuery(new QueryClient()),
			{ provide: SettlementsGateway, useValue: settlements },
			{ provide: PaymentMethodsGateway, useValue: methods },
			{
				provide: FxGateway,
				useValue: { routing: () => of({ settings: { paysInto: { ccavenue: [], razorpay: [], paypal: [] } } }) },
			},
			{
				provide: BanksGateway,
				useValue: { list: () => of({ items: [{ id: 'bank_hdfc', shortName: 'HDFC' }] }) },
			},
			{ provide: LocationsGateway, useValue: { list: () => of([]) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(SettlementImportPopup);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, methods };
}

describe('the payout’s provider, picked from Payment methods', () => {
	it('lists a card machine’s providers, fills its bank and name, and reads terminal IDs', async () => {
		const { fixture, page, methods } = mount();
		page.setKind('card_machine');
		await settle(fixture);
		expect(methods.providers).toHaveBeenCalledWith('card');
		expect(page.providers()).toEqual([PINE]);
		expect(page.fields()).toContain('terminalId');
		page.pickProvider('pm_pine');
		await settle(fixture);
		expect([page.methodRowId(), page.provider(), page.bankAccountId(), page.defaultBank()]).toEqual([
			'pm_pine',
			'Pine Labs',
			'bank_hdfc',
			'bank_hdfc',
		]);
		const element = fixture.nativeElement as HTMLElement;
		expect(element.querySelector('#stl_which')).not.toBeNull();
		expect(element.querySelector('#stl_store')).toBeNull();
		expect(
			page.machinesOf([
				{ instrumentId: 'pm_plutus1' },
				{ instrumentId: 'pm_plutus1' },
				{ instrumentId: 'pm_plutus2' },
				{ instrumentId: null },
				{},
			]),
		).toBe('Plutus 1 (2) · Plutus 2 (1)');
		page.pickProvider('nothing');
		expect(page.methodRowId()).toBe('');
	});

	it('offers a courier’s providers and a gateway’s, and keeps the typed name and store when none is set up', async () => {
		const { fixture, page, methods } = mount({ card: [] });
		page.setKind('cod');
		await settle(fixture);
		expect(methods.providers).toHaveBeenCalledWith('cashOnDelivery');
		expect(page.providers()).toEqual([]);
		page.setKind('gateway');
		await settle(fixture);
		expect(methods.providers).toHaveBeenCalledWith('gateway');
		expect([page.providers(), page.typesName(), page.provider()]).toEqual([[], true, 'CCAvenue']);
		expect(page.fields()).not.toContain('terminalId');
		page.setKind('card_machine');
		await settle(fixture);
		expect((fixture.nativeElement as HTMLElement).querySelector('#stl_store')).not.toBeNull();
		expect(page.machinesOf([{ instrumentId: 'pm_plutus1' }])).toBe('');
	});

	it('starts at the provider’s own bank for a gateway Settings › Payment method has no bank for yet', async () => {
		const cashfree = { ...PINE, id: 'pm_cashfree', path: ['Cashfree'], gateway: 'cashfree', machines: [] };
		const { fixture, page } = mount({ gateway: [cashfree as never] });
		await settle(fixture);
		expect([page.methodRowId(), page.gatewayBank(), page.defaultBank()]).toEqual(['pm_cashfree', '', 'bank_hdfc']);
	});
});
