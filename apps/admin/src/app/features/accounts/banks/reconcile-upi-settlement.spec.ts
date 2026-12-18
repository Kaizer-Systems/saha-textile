import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { ReconcilePage } from './reconcile-page';

import type { ReconcileRow } from '@saha-textile/contracts';

/**
 * Reconcile a bank account: the entries a rule makes from a statement line, in words. Counter UPI money reaching the
 * bank leaves UPI and card clearing; bank charges and interest keep their own words.
 */

const WORDS = {
	bank_new_upi_settlement: 'Move {{amount}} from UPI and card clearing to the bank',
	bank_new_gateway_topup: '{{amount}} paid to {{gateway}}',
	bank_new_interest: 'Interest of {{amount}}',
	bank_new_bank_charge: 'Bank charge {{amount}} with GST {{tax}} in it',
};

function reconcile() {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ReconcilePage,
			TranslocoTestingModule.forRoot({
				langs: { en: WORDS },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({})) } },
			{ provide: BanksGateway, useValue: {} },
			{ provide: AuthStore, useValue: { permissions: signal([]) } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: NotificationService, useValue: { showSuccess: vi.fn(), showError: vi.fn() } },
		],
	});
	TestBed.overrideComponent(ReconcilePage, { set: { template: '' } });
	return TestBed.createComponent(ReconcilePage).componentInstance;
}

const line = (match: Record<string, unknown>, money: { inPaise?: number; outPaise?: number }) =>
	({ id: 'bl_1', inPaise: 0, outPaise: 0, ...money, match, entries: [] }) as unknown as ReconcileRow;

/** Refunds brief D1: the entry a draft makes, after "new entry:" (pictures c1, c2). */
describe('a rule-made entry in words on the reconcile screen', () => {
	it('moves counter UPI money from UPI and card clearing to the bank, for the line’s amount in', () => {
		const page = reconcile();
		expect(page.newText(line({ entry: 'upi_settlement' }, { inPaise: 4_25_050 }))).toBe(
			'Move ₹4,250.50 from UPI and card clearing to the bank',
		);
	});

	it('keeps interest and bank charges in their own words', () => {
		const page = reconcile();
		expect([
			page.newText(line({ entry: 'interest' }, { inPaise: 1_234 })),
			page.newText(line({ entry: 'bank_charge', gstPercent: 18 }, { outPaise: 11_800 })),
		]).toEqual(['Interest of ₹12.34', 'Bank charge ₹118.00 with GST ₹18.00 in it']);
	});

	it('says the amount in both languages’ words', () => {
		for (const lang of ['en', 'bn']) {
			const words = JSON.parse(
				readFileSync(resolve(__dirname, `../../../../../public/assets/i18n/${lang}.json`), 'utf8'),
			) as Record<string, string>;
			expect(words['bank_new_upi_settlement']).toMatch(/\{\{\s*amount\s*\}\}/);
		}
	});
});

describe('money paid to a payment gateway on the reconcile screen (brief 26 revision 8, E5)', () => {
	it('names the gateway and the amount going out', () => {
		const page = reconcile();
		expect(page.newText(line({ entry: 'gateway_topup', gateway: 'paypal' }, { outPaise: 105_000 }))).toBe(
			'₹1,050.00 paid to PayPal',
		);
		expect(page.newText(line({ entry: 'gateway_topup', gateway: null }, { outPaise: 100 }))).toBe('₹1.00 paid to ');
	});
});
