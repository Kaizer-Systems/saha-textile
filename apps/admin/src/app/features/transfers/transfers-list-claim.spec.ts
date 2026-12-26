import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { TransfersListPage } from './transfers-list';

/** A transfer whose claim on the carrier still has money open says so beside its status in the list. */

const transfer = (id: string, carrierClaim: object | null) => ({
	id,
	number: `TR/26-27/${id}`,
	status: 'received',
	fromName: 'Barasat',
	toName: 'Gariahat',
	pieces: 4,
	valueINR: 46_200,
	challanNumber: null,
	branchInvoice: null,
	carrierClaim,
});

describe('a claim on the carrier in the transfers list', () => {
	it('shows what is still open, and nothing once it is paid or when there is none', async () => {
		const items = [transfer('1', { openINR: 1_500 }), transfer('2', { openINR: 0 }), transfer('3', null)];
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [
				TransfersListPage,
				TranslocoTestingModule.forRoot({
					langs: { en: { tr_claim_open_badge: 'Claim open {{open}}' } },
					translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
					preloadLangs: true,
				}),
			],
			providers: [
				provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
				{
					provide: TransfersGateway,
					useValue: { list: vi.fn(() => of({ items, total: 3, counts: { all: 3 } })) },
				},
				{ provide: Router, useValue: { navigate: vi.fn() } },
				{ provide: NgbModal, useValue: { open: vi.fn() } },
				{ provide: NotificationService, useValue: { showError: vi.fn(), showSuccess: vi.fn() } },
				{ provide: AuthStore, useValue: { permissions: signal(['transfer.index']) } },
			],
		});
		TestBed.overrideComponent(TransfersListPage, { set: { template: '' } });
		const fixture = TestBed.createComponent(TransfersListPage);
		fixture.detectChanges();
		const page = fixture.componentInstance;
		await vi.waitFor(() => expect(page.tableConfig().data).toHaveLength(3));
		const badges = page.tableConfig().data.map((row) => /Claim open [^<]*/.exec(String(row['statusHtml']))?.[0]);
		expect(badges).toEqual(['Claim open ₹1,500', undefined, undefined]);
	});
});
