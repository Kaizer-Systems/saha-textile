import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CASH_SHORT, CASH_SHORT_SAID, refused, speak } from '@core/accounts/cash-short.testing';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { RefundVouchersGateway } from '@core/accounts/refund-vouchers.gateway';
import { setDateLanguage } from '@core/i18n/date-language';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { RefundByHandPopup } from './refund-by-hand-popup';

/** Pay by bank transfer for a refused refund (accounts brief C2), promoted for Cancel and refund (B7-RF3). */
function setup(fail: string | null = null, permissions = ['refund.action']) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const notifier = { showError: vi.fn() };
	const byHand = vi.fn(() =>
		fail ? throwError(() => ({ error: { error: { message: fail } } })) : of({ id: 'rf_18', status: 'refunded' }),
	);
	const chart = vi.fn(() =>
		of({
			groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
			ledgers: [{ id: 'led_hdfc', name: 'HDFC', groupId: 'g_bank', active: true }],
		}),
	);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [RefundByHandPopup, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: RefundVouchersGateway, useValue: { byHand } },
			{ provide: LedgerGateway, useValue: { chart } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
		],
	});
	const fixture = TestBed.createComponent(RefundByHandPopup);
	return { fixture, popup: fixture.componentInstance, modal, notifier, byHand, chart };
}

describe('Pay by bank transfer (C2, B7-RF3)', () => {
	it('reads the cash and bank ledgers when given none, and keeps the ones it is given', async () => {
		const first = setup();
		expect((await first.popup.start('rf_18')).map((l) => l.id)).toEqual(['led_hdfc']);
		expect(first.chart).toHaveBeenCalledTimes(1);
		const given = setup();
		const kept = [{ id: 'led_cash', name: 'Cash in hand' }] as never;
		expect(await given.popup.start('rf_18', kept)).toBe(kept);
		expect(given.chart).not.toHaveBeenCalled();
		given.fixture.detectChanges();
		expect((given.fixture.nativeElement as HTMLElement).querySelectorAll('option')).toHaveLength(2);
	});

	it('says why there is no account to pay from, without asking the server for someone who may not read them', async () => {
		const looker = setup(null, ['order.index']);
		expect(await looker.popup.start('rf_18')).toEqual([]);
		expect(looker.chart).not.toHaveBeenCalled();
		looker.fixture.detectChanges();
		const el = looker.fixture.nativeElement as HTMLElement;
		expect([el.textContent?.includes('rf_ledgers_not_allowed'), el.querySelector('select')]).toEqual([true, null]);
		const down = setup();
		down.chart.mockReturnValueOnce(throwError(() => new Error('down')));
		await down.popup.start('rf_18');
		expect(down.popup.noLedgers()).toBe('failed');
	});

	it('lists no cash box of a location the person doesn’t work at, and picks the only account left (R4-18)', async () => {
		const groups = [
			{ id: 'g_cash', systemKey: 'cash_in_hand', parentId: null },
			{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
		];
		const ledger = (id: string, groupId: string) => ({ id, name: id, groupId, active: true });
		const books = (othersCashBoxes: string[]) =>
			of({
				groups,
				ledgers: [ledger('led_bar', 'g_cash'), ledger('led_gar', 'g_cash'), ledger('led_hdfc', 'g_bank')],
				othersCashBoxes,
			});
		const some = setup();
		some.chart.mockReturnValueOnce(books(['led_gar']));
		expect((await some.popup.start('rf_18')).map((l) => l.id)).toEqual(['led_bar', 'led_hdfc']);
		expect(some.popup.ledgerId()).toBe('');
		const one = setup();
		one.chart.mockReturnValueOnce(books(['led_bar', 'led_gar']));
		expect((await one.popup.start('rf_18')).map((l) => l.id)).toEqual(['led_hdfc']);
		expect(one.popup.ledgerId()).toBe('led_hdfc');
	});

	it('pays it from the ledger with the UTR typed and closes with the voucher', async () => {
		const { popup, modal, byHand } = setup();
		await popup.start('rf_18', [{ id: 'led_hdfc', name: 'HDFC' }] as never);
		popup.ledgerId.set('led_hdfc');
		popup.reference.set(' NEFT0001 ');
		await popup.confirm();
		expect(byHand).toHaveBeenCalledWith('rf_18', { ledgerId: 'led_hdfc', reference: 'NEFT0001' });
		expect(modal.close).toHaveBeenCalledWith({ id: 'rf_18', status: 'refunded' });
		expect(popup.busy()).toBe(false);
	});

	it('says why it was refused, in words when it knows the refusal, and stays open', async () => {
		for (const [fail = '', shown = ''] of [
			['refund_needs_cash_or_bank', 'rf_problem_refund_needs_cash_or_bank'],
			['Ledger gone', 'Ledger gone'],
		]) {
			const { popup, modal, notifier } = setup(fail);
			const words = speak('en');
			await popup.start('rf_18', [{ id: 'led_hdfc', name: 'HDFC' }] as never);
			await popup.confirm();
			expect(notifier.showError).toHaveBeenCalledWith(words[shown] ?? shown);
			expect(modal.close).not.toHaveBeenCalled();
		}
	});
});

describe('a refund paid by hand from a cash box that is short', () => {
	afterEach(() => setDateLanguage('en'));

	it.each(CASH_SHORT_SAID)('names the box, the day and the amount, and stays open (%s)', async (lang, said) => {
		const { popup, modal, notifier, byHand } = setup();
		const words = speak(lang);
		await popup.start('rf_18', [{ id: 'led_cash', name: 'Gariahat till' }] as never);
		byHand.mockReturnValueOnce(throwError(() => CASH_SHORT));
		await popup.confirm();
		expect(notifier.showError).toHaveBeenLastCalledWith(expect.stringContaining(said));
		// Another refusal reads as before.
		byHand.mockReturnValueOnce(throwError(() => refused('refund_needs_cash_or_bank')));
		await popup.confirm();
		expect(notifier.showError).toHaveBeenLastCalledWith(words['rf_problem_refund_needs_cash_or_bank']);
		expect(modal.close).not.toHaveBeenCalled();
	});
});
