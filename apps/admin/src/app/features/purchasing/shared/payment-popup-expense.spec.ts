// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { CUSTOM_ELEMENTS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { refusedStep } from '@core/accounts/refused-screen.testing';
import { SelfInvoicesGateway } from '@core/accounts/self-invoices.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { PartyOpeningsGateway } from '@core/business/party-openings.gateway';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';

import { PayByLawNotice } from './pay-by-law';
import { PaymentPopup, type PayableBill } from './payment-popup';

/** The words the admin ships for a refusal; every other key comes back as itself. */
const REFUSED = shippedWords('en', /^(eb|pur|accounts)_problem_|^bill_seen_/);

/** Record a payment from the supplier page against an expense bill (brief 25 EB2), beside purchase entries. */

const flush = async () => {
	for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const refusal = (message: string) => ({ error: { message } });
const ENTRY: PayableBill = {
	id: 'pe_1',
	number: 'PE/26-27/00031',
	billNumber: 'NWC/2241',
	totalINR: 48_400,
	paidINR: 0,
	leftINR: 48_400,
};
const EXPENSE: PayableBill = {
	id: 'eb_1',
	number: 'EB/26-27/000007',
	billNumber: 'BP-77',
	totalINR: 59_000,
	paidINR: 9_000,
	leftINR: 50_000,
	expenseBillVersion: 4,
};
const at = '2026-01-01T00:00:00.000Z';
const group = (id: string, systemKey: string) => ({
	id,
	systemKey,
	parentId: null,
	name: id,
	nature: 'asset',
	order: 0,
	createdAt: at,
	updatedAt: at,
});
const chartWith = (banks: string[]) => ({
	groups: [group('g_bank', 'bank_accounts')],
	ledgers: banks.map((id) => ({ id, name: id.toUpperCase(), groupId: 'g_bank', active: true })),
});

function setup(
	options: {
		chart?: ReturnType<typeof vi.fn>;
		pay?: ReturnType<typeof vi.fn>;
		payEntry?: ReturnType<typeof vi.fn>;
		payOpening?: ReturnType<typeof vi.fn>;
	} = {},
) {
	const close = vi.fn();
	const chart = options.chart ?? vi.fn(() => of(chartWith(['hdfc', 'sbi'])));
	const pay =
		options.pay ??
		vi.fn(() => of({ bill: { id: 'eb_1', paidINR: 59_000 }, voucher: { number: 'PV/26-27/000012' } }));
	const payPurchaseEntry =
		options.payEntry ?? vi.fn(() => of({ entry: { id: 'pe_1' }, voucher: { number: 'PV/26-27/000013' } }));
	const payOpening =
		options.payOpening ?? vi.fn(() => of({ opening: { id: 'open_1' }, voucher: { number: 'PV/26-27/000014' } }));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			PaymentPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: REFUSED },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(istDay(new Date())).provider,
			{ provide: NgbActiveModal, useValue: { close, dismiss: vi.fn() } },
			{ provide: NgbModal, useValue: { open: vi.fn() } },
			{ provide: SelfInvoicesGateway, useValue: { payPurchaseEntry } },
			{ provide: ExpenseBillsGateway, useValue: { pay } },
			{ provide: LedgerGateway, useValue: { chart } },
			{ provide: PartyOpeningsGateway, useValue: { pay: payOpening } },
		],
	});
	// The last legal day has its own spec; what the pop-up asks it about is read below.
	TestBed.overrideComponent(PaymentPopup, {
		remove: { imports: [PayByLawNotice] },
		add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
	});
	const fixture = TestBed.createComponent(PaymentPopup);
	fixture.detectChanges();
	const redraw = async () => {
		await flush();
		fixture.detectChanges();
		await flush();
		fixture.detectChanges();
	};
	return { fixture, popup: fixture.componentInstance, close, chart, pay, payPurchaseEntry, payOpening, redraw };
}

const el = <T extends HTMLElement = HTMLElement>(fixture: { nativeElement: HTMLElement }, selector: string) =>
	fixture.nativeElement.querySelector(selector) as T | null;
const enter = async (redraw: () => Promise<void>, box: Element | null, value: string) => {
	(box as HTMLInputElement).value = value;
	box?.dispatchEvent(new Event(box instanceof HTMLSelectElement ? 'change' : 'input'));
	await redraw();
};

describe('paying an expense bill from the payment pop-up (EB2)', () => {
	it('asks which bank on a purchase entry and an expense bill alike when there are several', async () => {
		const entries = setup();
		entries.popup.start([ENTRY]);
		await entries.redraw();
		expect(entries.chart).toHaveBeenCalledTimes(1);
		expect([entries.popup.takesProof(), entries.popup.choosesFrom()]).toEqual([true, true]);
		expect(entries.fixture.nativeElement.textContent).toContain('payment_proof');
		// ₹48,400 can't be saved until the bank is named; it then goes with the payment, for a transfer, UPI or a cheque.
		expect(entries.popup.canSave()).toBe(false);
		await enter(entries.redraw, el(entries.fixture, '#payment_paid_from'), 'sbi');
		await enter(entries.redraw, el(entries.fixture, '#payment_mode'), 'cheque');
		expect(entries.popup.canSave()).toBe(true);
		await entries.popup.save();
		expect(entries.payPurchaseEntry).toHaveBeenCalledWith(
			'pe_1',
			expect.objectContaining({ amountINR: 48_400, mode: 'cheque', paidFromLedgerId: 'sbi' }),
		);

		const { fixture, popup, chart, redraw } = setup();
		popup.start([ENTRY, EXPENSE], 'eb_1');
		await redraw();
		expect(chart).toHaveBeenCalledTimes(1);
		expect([popup.takesProof(), popup.choosesFrom(), popup.amount()]).toEqual([false, true, '50000']);
		expect(
			[...(el<HTMLSelectElement>(fixture, '#payment_paid_from')?.options ?? [])].map((o) => o.value),
		).toContain('sbi');
		expect(fixture.nativeElement.textContent).not.toContain('payment_proof');
		expect(popup.canSave()).toBe(false);
		await enter(redraw, el(fixture, '#payment_paid_from'), 'sbi');
		expect(popup.canSave()).toBe(true);
		await enter(redraw, el(fixture, '#payment_mode'), 'cash');
		expect([popup.choosesFrom(), el(fixture, '#payment_paid_from')]).toEqual([false, null]);
	});

	it('pays an expense bill through its own route with the bank picked and its version, and closes with the bill', async () => {
		const { fixture, popup, pay, close, redraw } = setup();
		popup.start([EXPENSE]);
		await redraw();
		await enter(redraw, el(fixture, '#payment_amount'), '20000');
		pickDay(el(fixture, '#payment_paid_on'), '2026-11-24');
		await enter(redraw, el(fixture, '#payment_reference'), '  NEFT 77 ');
		await enter(redraw, el(fixture, '#payment_paid_from'), 'hdfc');
		(el(fixture, '#payment_save') as HTMLButtonElement).click();
		await redraw();
		expect(pay).toHaveBeenCalledWith('eb_1', {
			amountINR: 20_000,
			paidOn: '2026-11-24',
			mode: 'bank_transfer',
			reference: 'NEFT 77',
			paidFromLedgerId: 'hdfc',
			version: 4,
			tds: null,
			cashOverLimit: null,
			bookOn: null,
		});
		expect(close).toHaveBeenCalledWith({ id: 'eb_1', paidINR: 59_000 });
	});

	it('pays with no bank when there is only one, or the chart could not be read', async () => {
		const one = setup({ chart: vi.fn(() => of(chartWith(['hdfc']))) });
		one.popup.start([EXPENSE]);
		await one.redraw();
		expect(one.popup.choosesFrom()).toBe(false);
		await one.popup.save();
		expect(one.pay).toHaveBeenCalledWith(
			'eb_1',
			expect.objectContaining({ paidFromLedgerId: null, reference: null }),
		);
		const failed = setup({ chart: vi.fn(() => throwError(() => new Error('down'))) });
		failed.popup.start([EXPENSE]);
		await failed.redraw();
		expect([failed.popup.banks(), failed.popup.canSave()]).toEqual([[], true]);
	});

	it('words an expense bill’s refusal, shows any other message as it came, and stays open', async () => {
		const pay = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusal('payment_choose_bank_ledger')))
			.mockReturnValueOnce(throwError(() => refusal('Supplier on hold')));
		const { fixture, popup, close, redraw } = setup({ pay, chart: vi.fn(() => of(chartWith(['hdfc']))) });
		popup.start([EXPENSE]);
		await redraw();
		await popup.save();
		await redraw();
		expect(popup.error()).toBe(REFUSED['eb_problem_payment_choose_bank_ledger']);
		expect(fixture.nativeElement.textContent).toContain(REFUSED['eb_problem_payment_choose_bank_ledger']);
		await popup.save();
		expect(popup.error()).toBe('Supplier on hold');
		expect([close.mock.calls.length, popup.saving()]).toEqual([0, false]);
	});

	it('pays a purchase entry from the only bank, with its proof, and says its refusal with what is left', async () => {
		const payEntry = vi
			.fn()
			.mockReturnValueOnce(throwError(() => refusedStep('overpayment', { leftINR: 4_200 })))
			.mockReturnValueOnce(of({ entry: { id: 'pe_1' }, voucher: { number: 'PV/26-27/000013' } }));
		const { popup, close, payPurchaseEntry, redraw } = setup({
			payEntry,
			chart: vi.fn(() => of(chartWith(['hdfc']))),
		});
		popup.start([ENTRY, EXPENSE]);
		await redraw();
		popup.proof.set({ assetId: 'asset_9', name: 'neft.png' } as never);
		await popup.save();
		expect(popup.error()).toBe('Only ₹4,200 is left to pay on this bill.');
		await popup.save();
		expect(payPurchaseEntry).toHaveBeenLastCalledWith('pe_1', expect.objectContaining({ proofAssetId: 'asset_9' }));
		expect(close).toHaveBeenCalledWith({ id: 'pe_1' });
	});

	it('pays a bill from before the books started through its own route, with no proof and no TDS', async () => {
		const payOpening = vi
			.fn()
			.mockReturnValueOnce(
				throwError(() => ({
					error: {
						error: {
							issues: [{ code: 'overpayment', message: 'overpayment', path: [], params: { leftINR: 9 } }],
						},
					},
				})),
			)
			.mockReturnValueOnce(of({ opening: { id: 'open_1' }, voucher: { number: 'PV/26-27/000014' } }));
		const { fixture, popup, close, pay, payPurchaseEntry, redraw } = setup({ payOpening });
		popup.start([
			{
				id: 'open_1',
				number: 'NT/118',
				billNumber: 'NT/118',
				totalINR: 47_200,
				paidINR: 0,
				leftINR: 47_200,
				opening: { businessId: 'biz_1', version: 3 },
			},
		]);
		await redraw();
		expect(popup.takesProof()).toBe(false);
		expect(fixture.nativeElement.textContent).not.toContain('payment_proof');
		// The last legal day of this bill is asked of the party it is owed to.
		const notice = () => fixture.debugElement.query(By.css('app-pay-by-law'));
		expect(notice().properties).toMatchObject({ supplierId: 'biz_1', paperId: 'open_1' });
		await enter(redraw, el(fixture, '#payment_amount'), '20000');
		pickDay(el(fixture, '#payment_paid_on'), '2026-11-24');
		await enter(redraw, el(fixture, '#payment_paid_from'), 'sbi');
		await popup.save();
		expect(popup.error()).toBe('purchasing_action_failed');
		await popup.save();
		expect(payOpening).toHaveBeenLastCalledWith('biz_1', 'open_1', {
			amountINR: 20_000,
			paidOn: '2026-11-24',
			mode: 'bank_transfer',
			reference: null,
			paidFromLedgerId: 'sbi',
			version: 3,
			cashOverLimit: null,
			bookOn: null,
		});
		expect(close).toHaveBeenCalledWith({ id: 'open_1' });
		expect([pay.mock.calls.length, payPurchaseEntry.mock.calls.length]).toEqual([0, 0]);
	});
});
