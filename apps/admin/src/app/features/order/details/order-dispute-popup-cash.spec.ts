import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ReturnsGateway } from '@core/accounts/returns.gateway';
import { OrdersGateway } from '@core/orders/orders.gateway';

import { OrderDisputePopup } from './order-dispute-popup';

/** A payment taken back in cash (wallet brief W18) that the books refuse is refused in words that name the limit. */
describe('a dispute’s money paid back in cash', () => {
	it('names the limit on cash from one person and what was taken that day, and keeps the popup open', async () => {
		const close = vi.fn();
		const refused = {
			error: {
				error: {
					message: 'cash_receipt_over_limit',
					issues: [{ code: 'cash_receipt_over_limit', params: { limitINR: 200_000, takenINR: 204_500 } }],
				},
			},
		};
		TestBed.configureTestingModule({
			providers: [
				{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
				{ provide: OrdersGateway, useValue: { recoverDispute: vi.fn(() => throwError(() => refused)) } },
				{ provide: ReturnsGateway, useValue: { view: () => of({ documents: [] }) } },
				{ provide: LedgerGateway, useValue: { chart: () => of({ groups: [], ledgers: [] }) } },
				{
					provide: TranslocoService,
					useValue: {
						translate: (key: string, params?: object) =>
							params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
						getActiveLang: () => 'en',
					},
				},
			],
		});
		TestBed.overrideComponent(OrderDisputePopup, { set: { imports: [], template: '' } });
		const popup = TestBed.createComponent(OrderDisputePopup).componentInstance;
		await popup.start(
			'recovery',
			{ order: { id: 'ord_1', orderNumber: 'ST-2611-881068' }, payments: [] } as never,
			{
				id: 'pdp_1',
				paymentId: 'pay_1',
				status: 'lost',
				currency: 'INR',
				amount: 5_500,
				heldINR: 5_500,
				walletHeldINR: 0,
				recoveries: [],
				close: { receivableINR: 5_500, on: '2026-12-18' },
				version: 2,
			} as never,
		);
		popup.bankLedgerId.set('led_cash');
		popup.reference.set('CR-0044');
		// The day it came in is picked: its box fills in today once it has asked for the days that work.
		expect(popup.canSave()).toBe(false);
		popup.on.set('2026-12-19');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(popup.error()).toBe('books_cash_over_limit_day(₹2,00,000|₹2,04,500)');
		expect(close).not.toHaveBeenCalled();
	});
});
