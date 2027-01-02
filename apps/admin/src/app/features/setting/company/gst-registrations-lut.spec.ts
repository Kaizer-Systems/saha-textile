// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { gstinCheckCharacter } from '@saha-textile/contracts';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CompanyGateway } from '@core/company/company.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { ShippingGateway } from '@core/shipping/shipping.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { GstRegistrationsSettings } from './gst-registrations';
import { checksAnswer } from './registration-checks.testing';

import type { GstRegistration, RegistrationChecksQuery } from '@saha-textile/contracts';

/**
 * The LUT for exports on a GST registration (locations and money brief §6, decision 7): typed once a year, shown only
 * while Settings › Shipping › Orders abroad is set to export, to those who may read the shipping settings.
 */

const GSTIN = `19AAPFU0939F1Z${gstinCheckCharacter('19AAPFU0939F1Z')}`;
const LUT = { arn: 'AD190326001234X', validTill: '2027-03-31' };
const REG = {
	id: 'reg_1',
	gstin: GSTIN,
	stateCode: '19',
	legalName: 'K.R. Marketing',
	tradeName: 'Saha Textile',
	terms: [
		{
			from: '2025-04-01',
			kind: 'regular',
			scheme: 'monthly',
			compositionRatePercent: null,
			lastYearTurnoverINR: 0,
			eInvoice: false,
			eInvoiceThirtyDays: false,
			annualReturn: false,
			reconciliationStatement: false,
			hsnDigits: 4,
		},
	],
	active: true,
	createdAt: '2025-04-01T00:00:00.000Z',
	updatedAt: '2025-04-01T00:00:00.000Z',
} as GstRegistration;

const settle = async (fixture: { whenStable: () => Promise<unknown>; detectChanges: () => void }) => {
	for (let i = 0; i < 6; i++) {
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
		fixture.detectChanges();
	}
};

function mount(policy: string, permissions = ['setting.index', 'company.edit', 'shipping.index']) {
	const gateway = {
		registrations: vi.fn(() => of([{ ...REG, lut: LUT }])),
		registrationChecks: vi.fn((asked: RegistrationChecksQuery) => of(checksAnswer(asked))),
		addRegistration: vi.fn(() => of(REG)),
		saveRegistration: vi.fn((..._args: [string, Record<string, unknown>]) => of(REG)),
	};
	const overview = vi.fn(() => of({ settings: { abroadPolicy: policy } }));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			GstRegistrationsSettings,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules('2026-12-26').provider,
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: CompanyGateway, useValue: gateway },
			{ provide: StockGateway, useValue: { shopDetails: () => of({ gstin: null, registrationId: null }) } },
			{ provide: ShippingGateway, useValue: { overview } },
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(GstRegistrationsSettings);
	fixture.detectChanges();
	return { fixture, page: fixture.componentInstance, gateway, overview, el: fixture.nativeElement as HTMLElement };
}

describe('the LUT on a GST registration', () => {
	it('is hidden while export is off, and a save leaves the LUT kept as it is', async () => {
		const { fixture, page, gateway, el } = mount('exportOffIndianInvoice');
		await settle(fixture);
		page.edit({ ...REG, lut: LUT });
		await settle(fixture);
		expect(el.querySelector('#gst_lut_arn')).toBeNull();
		await page.save();
		expect(gateway.saveRegistration.mock.calls[0]?.[1]).not.toHaveProperty('lut');
	});

	it('is not read without the shipping settings permission', async () => {
		const { fixture, page, overview } = mount('standardExport', ['setting.index', 'company.edit']);
		await settle(fixture);
		expect(overview).not.toHaveBeenCalled();
		expect(page.exportOn()).toBe(false);
	});

	it('shows while export is on, filled from the registration, checked and saved', async () => {
		const { fixture, page, gateway, el } = mount('standardExport');
		await settle(fixture);
		expect(page.exportOn()).toBe(true);
		page.edit({ ...REG, lut: LUT });
		await settle(fixture);
		expect((el.querySelector('#gst_lut_arn') as HTMLInputElement).value).toBe('AD190326001234X');
		expect(page.lutProblem()).toBeNull();
		page.patch({ lutArn: 'AB12' });
		await settle(fixture);
		expect(page.lutProblem()).toBe('arn');
		expect(el.querySelector('#gst_lut_arn')?.classList).toContain('is-invalid');
		await page.save();
		expect(gateway.saveRegistration).not.toHaveBeenCalled();
		page.patch({ lutArn: 'ad190326001234x', lutValidTill: '' });
		await settle(fixture);
		expect(page.lutProblem()).toBe('till');
		expect(el.querySelector('#gst_lut_till')?.classList).toContain('is-invalid');
		pickDay(el.querySelector('#gst_lut_till'), '2027-03-31');
		await settle(fixture);
		await page.save();
		expect(gateway.saveRegistration.mock.calls[0]?.[1]).toMatchObject({ lut: LUT });
		await settle(fixture);
		// Both left empty clears it.
		page.edit({ ...REG, lut: LUT });
		await settle(fixture);
		page.patch({ lutArn: ' ', lutValidTill: '' });
		await settle(fixture);
		expect(page.lutProblem()).toBeNull();
		await page.save();
		expect(gateway.saveRegistration.mock.calls[1]?.[1]).toMatchObject({ lut: null });
	});

	it('a registration without a LUT opens empty, as does a new one', async () => {
		const { fixture, page } = mount('standardExport');
		await settle(fixture);
		page.edit(REG);
		expect(page.draft()).toMatchObject({ lutArn: '', lutValidTill: '' });
		page.add();
		expect(page.draft()).toMatchObject({ lutArn: '', lutValidTill: '' });
		page.close();
		expect(page.lutProblem()).toBeNull();
	});
});
