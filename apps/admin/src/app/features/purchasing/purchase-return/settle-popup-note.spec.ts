import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { NEVER, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { AuthStore } from '@core/state/auth.store';

import { SettlePopup } from './settle-popup';

import type { PurchaseReturn } from '@saha-textile/contracts';

/** Settle a return by the supplier's credit note: what the note already settles, as the pop-up shows it. */

async function settling(gateway: Record<string, unknown>) {
	TestBed.configureTestingModule({
		imports: [
			SettlePopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [
			{ provide: PurchasingGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart: () => NEVER } },
			{ provide: AuthStore, useValue: { permissions: signal(['purchase_return.settle']) } },
			{ provide: NgbModal, useValue: {} },
			{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
		],
	});
	const fixture = TestBed.createComponent(SettlePopup);
	const find = <T extends HTMLElement>(css: string) => (fixture.nativeElement as HTMLElement).querySelector(css) as T;
	const type = async (css: string, value: string) => {
		const input = find<HTMLInputElement>(css);
		input.value = value;
		input.dispatchEvent(new Event('input'));
		input.dispatchEvent(new Event('change'));
		await fixture.whenStable();
		fixture.detectChanges();
	};
	/** What stands under the note's total: the only place that says how much of it is used. */
	const said = () =>
		find('#settle_note_total').closest('.col-sm-9')?.querySelector('.help-text')?.textContent?.trim();
	fixture.componentInstance.start({ id: 'pr_1', number: 'PR/1', totalINR: 1_000, settledINR: 0 } as PurchaseReturn);
	fixture.detectChanges();
	return { page: fixture.componentInstance, find, type, said };
}

describe('the credit note of a return being settled', () => {
	it('says so when it could not be read whether another return uses it, and forgets it once it could', async () => {
		const returnCreditNote = vi
			.fn()
			.mockReturnValueOnce(throwError(() => new Error('down')))
			.mockReturnValueOnce(
				of({
					number: 'CN/9',
					totalINR: 1_500,
					usedINR: 900,
					leftINR: 600,
					returns: [{ number: 'PR/0', amountINR: 900 }],
				}),
			);
		const { page, find, type, said } = await settling({ returnCreditNote });
		expect(said()).toBe('settle_note_total_help');
		await type('#settle_reference', 'CN/8');
		expect(said()).toBe('settle_note_unchecked');
		// The server counts the shares again when it is saved, so the person may go on.
		expect(find<HTMLButtonElement>('#settle_save').disabled).toBe(false);
		await type('#settle_reference', 'CN/9');
		expect([said(), page.amount(), page.noteUnread()]).toEqual(['settle_note_used', '600', false]);
	});

	it('keeps the reason of a refused save on screen when the note cannot be read again', async () => {
		const returnCreditNote = vi
			.fn()
			.mockReturnValueOnce(of({ number: 'CN/9', totalINR: null, usedINR: 0, leftINR: null, returns: [] }))
			.mockReturnValueOnce(throwError(() => new Error('down')));
		const refused =
			'Credit note CN/9 is for ₹1,000.00 and ₹100.00 of it is left. Settle at most that much with it.';
		const settleReturn = vi.fn(() => throwError(() => ({ error: { message: refused } })));
		const { page, find, type, said } = await settling({ returnCreditNote, settleReturn });
		await type('#settle_reference', 'CN/9');
		expect(said()).toBe('settle_note_total_help');
		await page.save();
		await type('#settle_amount', '1000');
		expect([find('.alert')?.textContent?.trim(), said()]).toEqual([refused, 'settle_note_unchecked']);
	});
});
