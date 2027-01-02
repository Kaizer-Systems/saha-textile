import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TransfersGateway } from '@core/transfers/transfers.gateway';

import { ClaimPaidPopup } from './claim-paid-popup';

import type { TransferView } from '@saha-textile/contracts';

/** The carrier's money came on 20 November; December's first day is the first one the books still take. */
const SHUT = {
	error: {
		issues: [
			{
				code: 'voucher_problem:period_locked',
				message: 'voucher_problem:period_locked',
				params: { bookOn: '2026-12-01' },
			},
		],
	},
};

/** The pop-up filled in for ₹4,000 of the claim; `answer` is what the person says to "Book it on 1 Dec 2026?". */
async function filled(answer: boolean, chart: object = { groups: [], ledgers: [] }, permissions: string[] = []) {
	const claimPaid = vi
		.fn((_id: string, _write: object) => of({ id: 'tr_1' }))
		.mockReturnValueOnce(throwError(() => SHUT) as never);
	const close = vi.fn();
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: TransfersGateway, useValue: { claimPaid } },
			{ provide: LedgerGateway, useValue: { chart: () => of(chart) } },
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			{
				provide: NgbModal,
				useValue: { open: () => ({ componentInstance: { start: vi.fn() }, result: Promise.resolve(answer) }) },
			},
		],
	});
	TestBed.overrideComponent(ClaimPaidPopup, { set: { imports: [], template: '' } });
	const popup = TestBed.createComponent(ClaimPaidPopup).componentInstance;
	await popup.start({ id: 'tr_1', version: 3, carrierClaim: { openINR: 4_000 } } as unknown as TransferView);
	popup.receivedOn.set('2026-11-20');
	popup.ledgerId.set('led_hdfc');
	popup.reference.set('NEFT 1');
	return { popup, claimPaid, close };
}

describe('where the carrier’s money may go (R4-18)', () => {
	it('is a bank or a cash box of the person’s own location; with neither it says why', async () => {
		const tills = (othersCashBoxes: string[]) => ({
			groups: [{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null }],
			ledgers: ['bar', 'gar'].map((id) => ({ id, name: id, groupId: 'g_cash', active: true })),
			othersCashBoxes,
		});
		const offered = async (chart: object, permissions = ['accounts.index']) => {
			const { popup } = await filled(true, chart, permissions);
			return [popup.into().map((l) => l.id), popup.noLedgers()];
		};
		expect(await offered(tills(['gar']))).toEqual([['bar'], null]);
		expect(await offered(tills(['bar', 'gar']))).toEqual([[], 'none_here']);
		expect(await offered({ groups: [], ledgers: [] })).toEqual([[], 'none']);
		expect(await offered(tills([]), [])).toEqual([[], 'not_allowed']);
	});
});

describe('Carrier paid, for money that came in a shut month', () => {
	it('is sent again with the first open day once the person accepts it: the day it came stays', async () => {
		const { popup, claimPaid, close } = await filled(true);
		await popup.confirm();
		const write = {
			amountINR: 4_000,
			receivedOn: '2026-11-20',
			ledgerId: 'led_hdfc',
			reference: 'NEFT 1',
			version: 3,
		};
		expect(claimPaid.mock.calls).toEqual([
			['tr_1', write],
			['tr_1', { ...write, bookOn: '2026-12-01' }],
		]);
		expect(close).toHaveBeenCalledWith({ id: 'tr_1' });
	});

	it('is not sent again when that day is declined, and says why its own month can’t take it', async () => {
		const { popup, claimPaid, close } = await filled(false);
		await popup.confirm();
		expect(claimPaid).toHaveBeenCalledTimes(1);
		expect(popup.problem()).toEqual({ key: 'book_on_declined_period_locked', params: {} });
		expect([close.mock.calls.length, popup.busy()]).toEqual([0, false]);
	});
});
