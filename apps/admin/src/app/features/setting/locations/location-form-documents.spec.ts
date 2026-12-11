import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { CompanyGateway } from '@core/company/company.gateway';
import { LocationsGateway } from '@core/locations/locations.gateway';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';

import { LocationFormPage } from './location-form';

/**
 * A location's documents (locations brief §9b): the company's name for "Name on its documents", and the saved
 * signatures "Signs its documents" offers.
 */

function setup(profile: Record<string, unknown> | null, signatures: unknown[] | null) {
	const formats = { signatures: vi.fn(() => of(signatures === null ? {} : { signatures })) };
	const company = {
		registrations: vi.fn(() => of([])),
		profile: vi.fn(() => of(profile)),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [LocationFormPage, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			// Settings › Shop details: a new location starts in the company's home State (audit MC-05).
			{ provide: StockGateway, useValue: { shopDetails: () => of({ homeStateCode: '19' }) } },
			{
				provide: LocationsGateway,
				useValue: { list: vi.fn(() => of([])), create: vi.fn(), save: vi.fn(), setActive: vi.fn() },
			},
			{ provide: CompanyGateway, useValue: company },
			{ provide: DocumentFormatService, useValue: formats },
			{ provide: AuthStore, useValue: { permissions: signal(['setting.index', 'location.edit']) } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(LocationFormPage);
	return { fixture, page: fixture.componentInstance, formats, company };
}

const settle = async (fixture: ReturnType<typeof setup>['fixture']) => {
	for (let i = 0; i < 4; i++) {
		await new Promise((r) => setTimeout(r, 0));
		fixture.detectChanges();
	}
};

describe('a location’s documents (§9b)', () => {
	it('names the company by its trade name, else its legal name', async () => {
		const trade = setup({ tradeName: 'Saha Textile', legalName: 'K.R. Marketing' }, []);
		await settle(trade.fixture);
		expect(trade.page.companyName()).toBe('Saha Textile');
		const legal = setup({ tradeName: '', legalName: 'K.R. Marketing' }, []);
		await settle(legal.fixture);
		expect(legal.page.companyName()).toBe('K.R. Marketing');
		const none = setup({ tradeName: '', legalName: '' }, []);
		await settle(none.fixture);
		expect(none.page.companyName()).toBe('');
		expect(none.company.profile).toHaveBeenCalled();
	});

	it('offers the saved signatures by name and title, else by their id', async () => {
		const { fixture, page, formats } = setup({ tradeName: 'Saha Textile' }, [
			{ id: 'sig_1', name: 'Store manager', title: 'Madhyamgram' },
			{ id: 'sig_2', name: 'Partner', title: '' },
			{ id: 'sig_3', name: '', title: '' },
		]);
		expect(page.signatures()).toEqual([]);
		expect(page.companyName()).toBe('');
		await settle(fixture);
		expect(formats.signatures).toHaveBeenCalled();
		expect(page.signatures()).toEqual([
			{ id: 'sig_1', label: 'Store manager · Madhyamgram' },
			{ id: 'sig_2', label: 'Partner' },
			{ id: 'sig_3', label: 'sig_3' },
		]);
		const empty = setup(null, null);
		await settle(empty.fixture);
		expect(empty.page.signatures()).toEqual([]);
		expect(empty.page.companyName()).toBe('');
	});
});
