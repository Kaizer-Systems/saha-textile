import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { TRANSFER_KEYS, TransfersGateway } from '@core/transfers/transfers.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { ReasonPopup, type ReasonAsk } from '@features/purchasing/shared/reason-popup';

import { ClaimPaidPopup } from './claim-paid-popup';
import { TransferPage } from './transfer-page';

/** The claim on a carrier for pieces lost on the way: paid, the rest written off, and each step undone. */

const transfer = (over: object = {}) => ({ id: 'tr_1', version: 6, crossGstin: false, ...over }) as never;
const refusal = (code: string) => throwError(() => ({ error: { error: { message: code } } })) as never;
/** What the person does with the pop-up: `reason` confirms with it, null closes it. */
let reason: string | null = 'They will not pay';
let paid: unknown = { id: 'tr_1' };

function open() {
	const asked: ReasonAsk[] = [];
	const start = vi.fn();
	const modals = {
		open: vi.fn((type: unknown, _options: object) => {
			if (type === ClaimPaidPopup)
				return {
					componentInstance: { start },
					result: paid ? Promise.resolve(paid) : Promise.reject(new Error('closed')),
				};
			let settle: { yes: (value: unknown) => void; no: (error: unknown) => void };
			const result = new Promise((yes, no) => (settle = { yes, no }));
			const begin = (ask: ReasonAsk) => {
				asked.push(ask);
				if (reason === null) settle.no(new Error('closed'));
				else ask.act(reason).then(settle.yes, settle.no);
			};
			return { componentInstance: { start: begin }, result };
		}),
	};
	const gateway = {
		one: vi.fn(() => of(undefined)),
		claimWriteOff: vi.fn((_id: string, _write: unknown) => of({ id: 'tr_1' }) as never),
		claimUndo: vi.fn((_id: string, _entry: string, _write: unknown) => of({ id: 'tr_1' }) as never),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const reread = vi.spyOn(client, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(client),
			{ provide: TransfersGateway, useValue: gateway },
			{ provide: LocationsGateway, useValue: { chip: () => of({ choices: [] }) } },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: Router, useValue: { navigate: vi.fn() } },
			{ provide: AuthStore, useValue: { permissions: () => [] } },
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'tr_1' })) } },
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, getActiveLang: () => 'en' },
			},
		],
	});
	TestBed.overrideComponent(TransferPage, { set: { imports: [], template: '' } });
	const c = TestBed.createComponent(TransferPage).componentInstance;
	return { c, modals, asked, start, gateway, notifier, reread };
}

beforeEach(() => {
	reason = 'They will not pay';
	paid = { id: 'tr_1' };
});

describe('the claim on the carrier', () => {
	it('is paid in its pop-up, and the page reads the transfer again', async () => {
		const { c, start, notifier, reread } = open();
		const t = transfer();
		await c.openClaimPaid(t);
		expect(start).toHaveBeenCalledWith(t);
		expect(notifier.showSuccess).toHaveBeenCalledWith('tr_claim_done_paid');
		expect(reread).toHaveBeenCalledWith({ queryKey: TRANSFER_KEYS.all });
	});

	it('stays as it is when the pop-up is closed', async () => {
		paid = null;
		reason = null;
		const { c, gateway, notifier, reread } = open();
		await c.openClaimPaid(transfer());
		await c.writeOffClaim(transfer(), 500);
		expect(gateway.claimWriteOff).not.toHaveBeenCalled();
		expect([notifier.showSuccess.mock.calls.length, reread.mock.calls.length]).toEqual([0, 0]);
	});

	it('has its rest written off with why, saying so where the branches have different GSTINs', async () => {
		const { c, modals, asked, gateway, notifier } = open();
		await c.writeOffClaim(transfer(), 1_250);
		await c.writeOffClaim(transfer({ crossGstin: true }), 1_250);
		expect(modals.open).toHaveBeenCalledWith(ReasonPopup, expect.anything());
		expect(asked.map((ask) => [ask.body, ask.params])).toEqual([
			['tr_claim_write_off_body', { open: '₹1,250' }],
			['tr_claim_write_off_body_branch', { open: '₹1,250' }],
		]);
		expect(gateway.claimWriteOff).toHaveBeenCalledWith('tr_1', { reason: 'They will not pay', version: 6 });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_claim_done_written_off');
	});

	it('has one step undone, named with its entry and amount', async () => {
		const { c, asked, gateway, notifier } = open();
		await c.undoClaim(transfer(), { id: 'e_1', kind: 'paid', voucherNumber: 'RV/1', amountINR: 300 } as never);
		expect(asked[0]).toMatchObject({ title: 'tr_claim_undo_paid', params: { entry: 'RV/1', amount: '₹300' } });
		expect(gateway.claimUndo).toHaveBeenCalledWith('tr_1', 'e_1', { reason: 'They will not pay', version: 6 });
		expect(notifier.showSuccess).toHaveBeenLastCalledWith('tr_claim_done_undone');
	});

	it('is refused in the transfer screens’ own words, for the pop-up to show', async () => {
		const { c, asked, gateway, notifier } = open();
		gateway.claimWriteOff.mockReturnValue(refusal('transfer_claim_settled'));
		await c.writeOffClaim(transfer(), 500);
		await expect(asked[0]?.act('Again')).rejects.toEqual({
			error: { message: 'tr_problem_transfer_claim_settled' },
		});
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});
});
