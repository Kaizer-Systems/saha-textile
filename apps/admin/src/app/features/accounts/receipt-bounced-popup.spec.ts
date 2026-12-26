// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { Select2 } from 'ng-select2-component';
import { describe, expect, it, vi } from 'vitest';

import { pickDay } from '@core/date-rules/day-limits.testing';
import { dayRules } from '@core/date-rules/day-rules.testing';

import { askBounced, type BouncedAsk, ReceiptBouncedPopup } from './receipt-bounced-popup';

const TODAY = istDay(new Date());
const LEDGERS = [{ id: 'led_charges', name: 'Bank charges recovered' }];
const refusal = (code: string, params: Record<string, unknown> = {}) => ({
	error: { error: { issues: [{ code, message: code, path: [], params }] } },
});

function setup(over: Partial<BouncedAsk> = {}, answers: ('yes' | 'no')[] = []) {
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const modals = {
		open: vi.fn(() => {
			const answer = answers.shift();
			const result = answer === 'yes' ? Promise.resolve(true) : Promise.reject(new Error('closed'));
			result.catch(() => undefined);
			return { componentInstance: { start: vi.fn() }, result };
		}),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			ReceiptBouncedPopup,
			TranslocoTestingModule.forRoot({
				langs: {
					en: {
						undo_problem_receipt_already_bounced: 'It was entered as returned before.',
						undo_problem_failed: 'It could not be saved. Try again.',
						date_refused_said: '{{why}}',
						date_refused_before_event: '{{field}} can’t be {{sent}}: {{happened}} on {{day}}.',
					},
				},
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			dayRules(TODAY).provider,
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: modals },
		],
	});
	const act = vi.fn(async (_write: unknown): Promise<unknown> => undefined);
	const fixture = TestBed.createComponent(ReceiptBouncedPopup);
	const element = fixture.nativeElement as HTMLElement;
	const find = <T extends HTMLElement>(selector: string) => element.querySelector(selector) as T;
	const popup = fixture.componentInstance;
	const type = (selector: string, value: string) => {
		const box = find<HTMLInputElement>(selector);
		box.value = value;
		box.dispatchEvent(new Event('input'));
		fixture.detectChanges();
	};
	const open = () => {
		popup.start({
			what: 'RC/26-27/000161',
			receivedOn: '2026-12-10',
			chargeLedgers: LEDGERS,
			act,
			...over,
		});
		fixture.detectChanges();
	};
	const confirm = async () => {
		find<HTMLButtonElement>('#bounced_confirm').click();
		await vi.waitFor(() => expect(popup.busy()).toBe(false));
		fixture.detectChanges();
	};
	return { fixture, popup, modal, modals, act, element, find, type, open, confirm };
}

describe('"Cheque bounced"', () => {
	it('shows nothing before it is told which receipt, and confirms nothing', async () => {
		const { fixture, popup, element, act } = setup();
		fixture.detectChanges();
		expect([element.textContent?.trim(), popup.canConfirm(), popup.received()]).toEqual([
			'',
			false,
			[{ event: 'received', on: null }],
		]);
		await popup.confirm();
		expect(act).not.toHaveBeenCalled();
	});

	it('opens on today, takes no day before the receipt’s own nor after today, and needs a reason', async () => {
		const { fixture, popup, find, type, open, confirm, act, modal } = setup();
		open();
		expect(popup.returnedOn()).toBe(TODAY);
		const button = find<HTMLButtonElement>('#bounced_confirm');
		expect(button.disabled).toBe(true);
		type('#bounced_reason', ' No funds in the account ');
		expect(button.disabled).toBe(false);
		// Received on 10 December: the bank can't have returned it on the 9th, nor tomorrow.
		for (const day of ['2026-12-09', '2027-12-10']) {
			pickDay(find('#bounced_on'), day);
			fixture.detectChanges();
			expect([button.disabled, find('#bounced_on').classList.contains('is-invalid')]).toEqual([true, true]);
		}
		pickDay(find('#bounced_on'), '2026-12-10');
		fixture.detectChanges();
		expect(button.disabled).toBe(false);
		await confirm();
		expect(act).toHaveBeenCalledWith({
			returnedOn: '2026-12-10',
			reason: 'No funds in the account',
			bookOn: null,
			charge: null,
		});
		expect(modal.close).toHaveBeenCalledWith(true);
	});

	it('passes the bank’s charge on only with its amount and the ledger it goes to', async () => {
		const { fixture, popup, find, type, open, confirm, act, modal } = setup();
		act.mockResolvedValueOnce({ id: 'rc_1' });
		open();
		type('#bounced_reason', 'Returned');
		const tick = find<HTMLInputElement>('#bounced_charge_on');
		tick.checked = true;
		tick.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		expect(popup.canConfirm()).toBe(false);
		type('#bounced_charge', '295');
		expect(popup.canConfirm()).toBe(false);
		const ledger = fixture.debugElement.query(By.directive(Select2));
		ledger.triggerEventHandler('update', { value: 'led_charges' });
		expect(popup.canConfirm()).toBe(true);
		ledger.triggerEventHandler('update', { value: null });
		expect(popup.canConfirm()).toBe(false);
		ledger.triggerEventHandler('update', { value: 'led_charges' });
		type('#bounced_charge', '0');
		expect(popup.canConfirm()).toBe(false);
		type('#bounced_charge', '295');
		await confirm();
		expect(act).toHaveBeenCalledWith(
			expect.objectContaining({ charge: { amountINR: 295, ledgerId: 'led_charges' } }),
		);
		expect(modal.close).toHaveBeenCalledWith({ id: 'rc_1' });
	});

	it('offers no charge when there is no ledger for it, and closes on its two buttons', () => {
		const { find, open, modal } = setup({ chargeLedgers: [] });
		open();
		expect(find('#bounced_charge_on')).toBeNull();
		find('.btn-close').click();
		find('.btn-outline').click();
		expect(modal.dismiss).toHaveBeenCalledTimes(2);
	});

	it('asks for the first open day when that month is shut, and books it there once accepted', async () => {
		const shut = refusal('voucher_problem:period_locked', { bookOn: '2027-01-01' });
		const yes = setup({}, ['yes']);
		yes.act.mockRejectedValueOnce(shut);
		yes.open();
		yes.type('#bounced_reason', 'Returned');
		await yes.confirm();
		expect(yes.act).toHaveBeenLastCalledWith(expect.objectContaining({ bookOn: '2027-01-01' }));
		expect(yes.modal.close).toHaveBeenCalledWith(true);
		const no = setup({}, ['no']);
		no.act.mockRejectedValueOnce(shut);
		no.open();
		no.type('#bounced_reason', 'Returned');
		await no.confirm();
		expect([no.act.mock.calls.length, no.modal.close.mock.calls.length]).toEqual([1, 0]);
		expect(no.element.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
			'It could not be saved. Try again.',
		);
	});

	it('keeps a refusal in the pop-up: a day’s in the days’ own words, any other by its code', async () => {
		const { type, open, confirm, act, modal, element } = setup();
		const said = () => element.querySelector('[role="alert"]')?.textContent?.trim();
		act.mockRejectedValueOnce(
			refusal('bounce_before_receipt', {
				field: 'businessReceipt.returnedOn',
				sent: '2026-12-09',
				why: 'before_event',
				event: 'received',
				boundary: '2026-12-10',
			}),
		)
			.mockRejectedValueOnce(refusal('receipt_already_bounced'))
			.mockRejectedValueOnce(new Error('down'));
		open();
		type('#bounced_reason', 'Returned');
		await confirm();
		expect(said()).toContain('can’t be 9 Dec 2026');
		await confirm();
		expect(said()).toBe('It was entered as returned before.');
		await confirm();
		expect(said()).toBe('It could not be saved. Try again.');
		expect(modal.close).not.toHaveBeenCalled();
	});

	it('is opened for one receipt and answers whether it went through', async () => {
		const ask: BouncedAsk = { what: 'x', receivedOn: '2026-12-10', chargeLedgers: [], act: async () => undefined };
		for (const [result, answer] of [
			[Promise.resolve(true), true],
			[Promise.resolve(undefined), false],
			[Promise.reject(new Error('closed')), false],
		] as const) {
			const start = vi.fn();
			const open = vi.fn(() => ({ componentInstance: { start }, result }));
			expect(await askBounced({ open } as unknown as NgbModal, ask)).toBe(answer);
			expect([open.mock.calls.length, start.mock.calls]).toEqual([1, [[ask]]]);
		}
	});
});
