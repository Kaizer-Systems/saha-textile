// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { NEVER, Observable, Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';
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
			dayRules(istDay(new Date())).provider,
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
	return { page: fixture.componentInstance, find, type, said, show: () => fixture.detectChanges() };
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
		// A credit note without the total printed on it settles nothing.
		await type('#settle_note_total', '');
		expect(find<HTMLButtonElement>('#settle_save').disabled).toBe(true);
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

describe('the note read while the person goes on typing', () => {
	it('takes no answer for a number or a date typed over since, and reads nothing without them', async () => {
		const answers: Subject<unknown>[] = [];
		const returnCreditNote = vi.fn(() => {
			answers.push(new Subject());
			return answers.at(-1);
		});
		const { page } = await settling({ returnCreditNote });
		const answer = async (one: number, usedINR: number) => {
			answers[one]?.next({ number: '', totalINR: 1_000, usedINR, leftINR: 1_000 - usedINR, returns: [] });
			answers[one]?.complete();
			await new Promise((done) => setTimeout(done, 0));
		};
		await page.readNote();
		expect(returnCreditNote).not.toHaveBeenCalled();
		page.reference.set('CN/8');
		void page.readNote();
		page.reference.set('CN/9');
		void page.readNote();
		await answer(1, 400);
		await answer(0, 900);
		expect([page.amount(), page.noteUse()?.usedINR]).toEqual(['600', 400]);
		void page.readNote();
		page.noteDate.set('2026-11-01');
		await answer(2, 950);
		expect(page.amount()).toBe('600');
		page.noteDate.set('');
		await page.readNote();
		expect(returnCreditNote).toHaveBeenCalledTimes(3);
	});
});

describe('a settlement that was refused: what was typed stays', () => {
	const share = (over: object) => ({
		number: 'CN/9',
		totalINR: null,
		usedINR: 0,
		leftINR: null,
		returns: [],
		...over,
	});
	const doc = (settledINR: number) => ({ id: 'pr_1', number: 'PR/1', totalINR: 1_000, settledINR });
	const shut = throwError(() => ({ error: { message: 'voucher_problem:period_locked' } }));
	const sent = (settleReturn: ReturnType<typeof vi.fn>) =>
		settleReturn.mock.calls.map(([, body]) => {
			const { amountINR, noteTotalINR } = body as { amountINR: number; noteTotalINR?: number };
			return [amountINR, noteTotalINR];
		});

	it('₹300 typed of ₹600 possible stays ₹300, so the second press settles ₹300', async () => {
		const settleReturn = vi
			.fn()
			.mockReturnValueOnce(shut)
			.mockReturnValueOnce(of(doc(300)));
		const used = share({
			totalINR: 1_500,
			usedINR: 900,
			leftINR: 600,
			returns: [{ number: 'PR/0', amountINR: 900 }],
		});
		const { page, find, type, show } = await settling({
			settleReturn,
			returnCreditNote: () => of(used),
			returnDoc: () => of(doc(0)),
		});
		await type('#settle_reference', 'CN/9');
		expect(page.amount()).toBe('600');
		await type('#settle_amount', '300');
		await page.save();
		expect(page.amount()).toBe('300');
		show();
		expect([find('.alert')?.textContent?.trim(), page.amount(), page.noteTotal(), page.cameDown()]).toEqual([
			'accounts_problem_period_locked',
			'300',
			'1500',
			null,
		]);
		await page.save();
		expect(sent(settleReturn)).toEqual([
			[300, 1_500],
			[300, 1_500],
		]);
	});

	it('comes down to what is left of the note now, says so, and shows the total the server keeps for it', async () => {
		const settleReturn = vi.fn().mockReturnValue(shut);
		const returnCreditNote = vi
			.fn()
			.mockReturnValueOnce(of(share({})))
			.mockReturnValueOnce(of(share({ totalINR: 1_200, usedINR: 1_000, leftINR: 200 })));
		const { page, find, type, show } = await settling({
			settleReturn,
			returnCreditNote,
			returnDoc: () => of(doc(0)),
		});
		await type('#settle_reference', 'CN/9');
		await type('#settle_note_total', '1500');
		await type('#settle_amount', '300');
		await page.save();
		show();
		expect([page.amount(), page.noteTotal()]).toEqual(['200', '1200']);
		expect(page.cameDown()).toEqual({ typed: '₹300', left: '₹200' });
		expect(find('#settle_came_down').textContent?.trim()).toBe('amount_came_down');
		// Typed again, it is the person's own figure.
		await type('#settle_amount', '150');
		expect(find('#settle_came_down')).toBeNull();
	});

	it('a note whose total nobody kept leaves the total typed, and the amount with it', async () => {
		const settleReturn = vi.fn().mockReturnValue(shut);
		const returnCreditNote = vi.fn(() => of(share({ usedINR: 900 })));
		const { page, type } = await settling({ settleReturn, returnCreditNote, returnDoc: () => of(doc(0)) });
		await type('#settle_reference', 'CN/9');
		await type('#settle_note_total', '1300');
		await type('#settle_amount', '250');
		await page.save();
		expect([page.amount(), page.noteTotal(), page.cameDown()]).toEqual(['250', '1300', null]);
	});

	it('comes down to what is left of the return, settled in part or in full by someone else meanwhile', async () => {
		for (const [settled, left, canSave] of [
			[900, '100', true],
			[1_000, '0', false],
		] as const) {
			TestBed.resetTestingModule();
			const { page, type } = await settling({
				settleReturn: vi.fn().mockReturnValue(shut),
				returnDoc: () => of(doc(settled)),
			});
			page.how.set('later_bill');
			await type('#settle_amount', '300');
			await page.save();
			expect([page.amount(), page.canSave()]).toEqual([left, canSave]);
			expect(page.cameDown()?.typed).toBe('₹300');
		}
	});

	it('nothing typed in the amount: nothing is filled in', async () => {
		let answer = () => undefined as void;
		const settleReturn = vi.fn(
			() =>
				new Observable((seen) => {
					answer = () => seen.error({ error: { message: 'voucher_problem:period_locked' } });
				}),
		);
		const { page, type } = await settling({ settleReturn, returnDoc: () => of(doc(900)) });
		page.how.set('later_bill');
		const saving = page.save();
		// Emptied while the answer was on its way.
		await type('#settle_amount', '');
		answer();
		await saving;
		expect([page.amount(), page.cameDown()]).toEqual(['', null]);
	});
});
