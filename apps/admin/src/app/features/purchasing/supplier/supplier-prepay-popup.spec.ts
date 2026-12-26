// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';

import { SupplierPrepayPopup } from './supplier-prepay-popup';

/** The words the admin ships for a refusal; every other key comes back as itself. */
const REFUSED = shippedWords('en', /^(eb|pur|accounts)_problem_|^bill_seen_/);

/** Brief 26 revision 10, H3: "Pay in advance" and "Used this month" on the supplier page. */

const CHART = (banks: number) => ({
	groups: [{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null }],
	ledgers: Array.from({ length: banks }, (_, i) => ({
		id: `led_${i}`,
		name: `Bank ${i}`,
		groupId: 'g_bank',
		active: true,
	})),
});

function setup(options: { banks?: number; chart?: 'fails'; fail?: string } = {}) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const refuse = () => throwError(() => ({ error: { error: { message: options.fail } } }));
	const gateway = {
		payAdvance: vi.fn(() => (options.fail ? refuse() : of({ id: 'pv_1' }))),
		useUp: vi.fn(() => (options.fail ? refuse() : of({ prepaidINR: 0 }))),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			SupplierPrepayPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: REFUSED },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(TODAY).provider,
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: ExpenseBillsGateway, useValue: gateway },
			{
				provide: LedgerGateway,
				useValue: {
					chart: () =>
						options.chart === 'fails' ? throwError(() => new Error('down')) : of(CHART(options.banks ?? 2)),
				},
			},
		],
	});
	const fixture = TestBed.createComponent(SupplierPrepayPopup);
	return { fixture, popup: fixture.componentInstance, gateway, modal, element: fixture.nativeElement as HTMLElement };
}

const TODAY = istDay(new Date());
const MSG91 = { id: 'sup_9', name: 'MSG91' };

describe('paying a supplier before the bill', () => {
	it('pays an advance from the bank picked when there are several, and from the cash ledger in cash', async () => {
		const { fixture, popup, gateway, modal, element } = setup();
		await popup.start('advance', MSG91);
		fixture.detectChanges();
		expect([popup.step(), popup.name(), popup.banks().length, popup.amount()]).toEqual(['advance', 'MSG91', 2, '']);
		expect(element.querySelector('#prepay_amount')).not.toBeNull();
		popup.amount.set('20,000');
		expect(popup.canSave()).toBe(false);
		popup.paidFrom.set('led_1');
		popup.reference.set(' NEFT 9 ');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		// The day its box filled in.
		expect(gateway.payAdvance).toHaveBeenCalledWith('sup_9', {
			amountINR: 20_000,
			paidOn: TODAY,
			mode: 'bank_transfer',
			reference: 'NEFT 9',
			paidFromLedgerId: 'led_1',
			cashOverLimit: null,
			requestKey: expect.stringMatching(/^supplier-prepay-[\w-]{36}$/),
		});
		expect(modal.close).toHaveBeenCalledWith({ id: 'pv_1' });
		popup.mode.set('cash');
		popup.reference.set('');
		expect(popup.canSave()).toBe(true);
		await popup.save();
		expect(gateway.payAdvance).toHaveBeenLastCalledWith(
			'sup_9',
			expect.objectContaining({ mode: 'cash', reference: null, paidFromLedgerId: null }),
		);
		popup.mode.set('upi');
		popup.paidFrom.set('');
		expect(popup.canSave()).toBe(false);
	});

	it('needs no bank picked with one bank or none, and none when the books can’t be read', async () => {
		const one = setup({ banks: 1 });
		await one.popup.start('advance', MSG91);
		one.fixture.detectChanges();
		one.popup.amount.set('100');
		expect(one.popup.canSave()).toBe(true);
		const down = setup({ chart: 'fails' });
		await down.popup.start('advance', MSG91);
		down.fixture.detectChanges();
		expect(down.popup.banks()).toEqual([]);
		expect(down.element.querySelector('.alert')?.textContent?.trim()).toBe('rf_ledgers_failed');
	});

	it('moves what was used of a recharge, never more than is still prepaid', async () => {
		const { fixture, popup, gateway, element } = setup();
		await popup.start('use', MSG91, 3_250, '2026-12-01');
		fixture.detectChanges();
		expect([popup.amount(), popup.banks()]).toEqual(['3250', []]);
		// Nothing is used before the first recharge's bill.
		pickDay(element.querySelector('#prepay_date'), '2026-11-30');
		fixture.detectChanges();
		expect(popup.canSave()).toBe(false);
		pickDay(element.querySelector('#prepay_date'), TODAY);
		fixture.detectChanges();
		// Rupees shown as rupees (the paise formatter is given paise).
		expect(popup.inr(3_250)).toBe('₹3,250.00');
		expect(element.textContent).toContain('supplier_prepay_help_use');
		popup.note.set(' November SMS ');
		await popup.save();
		expect(gateway.useUp).toHaveBeenCalledWith('sup_9', {
			amountINR: 3_250,
			date: TODAY,
			note: 'November SMS',
			requestKey: expect.stringMatching(/^supplier-prepay-[\w-]{36}$/),
		});
		popup.amount.set('3250.01');
		expect(popup.canSave()).toBe(false);
		const empty = setup();
		await empty.popup.start('use', MSG91);
		expect(empty.popup.amount()).toBe('');
	});

	it('refuses an empty amount, a missing date or while busy, and says why the server refused', async () => {
		const { popup, gateway } = setup({ fail: 'supplier_prepaid_short' });
		await popup.start('use', MSG91, 100);
		popup.date.set('');
		expect(popup.canSave()).toBe(false);
		await popup.save();
		expect(gateway.useUp).not.toHaveBeenCalled();
		popup.date.set('2026-11-30');
		popup.amount.set('abc');
		expect(popup.canSave()).toBe(false);
		popup.amount.set('0');
		expect(popup.canSave()).toBe(false);
		popup.amount.set('50');
		popup.busy.set(true);
		expect(popup.canSave()).toBe(false);
		popup.busy.set(false);
		await popup.save();
		expect(popup.error()).toBe(REFUSED['eb_problem_supplier_prepaid_short']);
		expect(popup.busy()).toBe(false);
		const other = setup({ fail: 'Network down' });
		await other.popup.start('advance', MSG91);
		other.fixture.detectChanges();
		other.popup.amount.set('10');
		other.popup.mode.set('cash');
		await other.popup.save();
		expect(other.popup.error()).toBe('Network down');
	});
});
