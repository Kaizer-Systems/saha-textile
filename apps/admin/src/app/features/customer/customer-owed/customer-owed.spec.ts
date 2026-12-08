import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it, vi } from 'vitest';

import { shortDate } from '@core/purchasing/purchasing-format';

import { CustomerOwed } from './customer-owed';

import type { WalletOwnerRef } from '@core/orders/orders.gateway';
import type { CustomerOwedRow } from '@saha-textile/contracts';

/** Wallet brief W19: the "Owed by the customer" card on the customer's page. */

const data = signal<CustomerOwedRow[] | undefined>(undefined);
const asked: Array<() => WalletOwnerRef | null> = [];
vi.mock('@core/orders/orders.gateway', async (original) => ({
	...(await original<typeof import('@core/orders/orders.gateway')>()),
	injectOwedQuery: (owner: () => WalletOwnerRef | null) => (asked.push(owner), { data }),
}));

describe('the "Owed by the customer" card (wallet brief W19)', () => {
	it('reads the owner’s rows, shows none before they arrive, and formats money and days', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [{ provide: TranslocoService, useValue: { translate: (k: string) => k } }],
		});
		TestBed.overrideComponent(CustomerOwed, { set: { imports: [], template: '' } });
		const fixture = TestBed.createComponent(CustomerOwed);
		fixture.componentRef.setInput('owner', { kind: 'customer', id: 'cus_1' });
		const card = fixture.componentInstance;
		expect(asked.at(-1)?.()).toEqual({ kind: 'customer', id: 'cus_1' });
		data.set(undefined);
		expect(card.rows()).toEqual([]);
		const row = {
			disputeId: 'pdp_1',
			caseId: 'PP-D-27184',
			orderId: 'ord_1',
			orderNumber: 'ST-2611-881068',
			since: '2026-12-18',
			owedINR: 5_500,
			paidBackINR: 2_200,
			leftINR: 3_300,
			status: 'writeOffAsked',
		} as CustomerOwedRow;
		data.set([row]);
		expect(card.rows()).toEqual([row]);
		expect([card.inr(3_300), card.day('2026-12-18')]).toEqual(['₹3,300', shortDate('2026-12-18')]);
	});
});
