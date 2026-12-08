import { TestBed } from '@angular/core/testing';

import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { ExtraDayArrearsPopup, type ExtraArrearsPerson } from './extra-day-arrears-popup';

import type { ExtraDayArrears } from '@saha-textile/contracts';

/**
 * Extra-day arrears brief (approved 3 Dec 2026): the choice asked when a rise dated back reaches a month that paid an
 * extra day from a day of the old salary: one person's days, or a cycle's people; nothing picked when it opens, Save
 * waiting for a pick (XA-D1), Back saving nothing.
 */

const day = (over: Partial<ExtraDayArrears>): ExtraDayArrears => ({
	month: '2026-11',
	day: '2026-11-15',
	reason: 'Festival rush',
	pays: [{ kind: 'multiple', times: 2 }],
	paidINR: 1_066.67,
	nextINR: 1_133.33,
	differenceINR: 66.66,
	...over,
});
const FIXED = day({
	month: '2026-10',
	day: '2026-10-18',
	reason: 'Stock count',
	pays: [{ kind: 'fixed', amountINR: 500 }],
	paidINR: 500,
	nextINR: 500,
	differenceINR: 0,
});
const RINA: ExtraArrearsPerson = { name: 'Rina Das', headsINR: 2_000, extraINR: 66.66, extraDays: [FIXED, day({})] };

function mount() {
	TestBed.resetTestingModule();
	const active = { close: vi.fn(), dismiss: vi.fn() };
	TestBed.configureTestingModule({
		imports: [
			ExtraDayArrearsPopup,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [{ provide: NgbActiveModal, useValue: active }],
	});
	const fixture = TestBed.createComponent(ExtraDayArrearsPopup);
	const find = <T extends HTMLElement = HTMLElement>(selector: string) =>
		fixture.nativeElement.querySelector(selector) as T | null;
	const text = (selector: string) => find(selector)?.textContent?.replace(/\s+/g, ' ').trim();
	/** A table row's cells, each trimmed, one space between. */
	const cells = (selector: string) =>
		[...(find(selector)?.querySelectorAll('td') ?? [])].map((td) => td.textContent?.trim()).join(' ');
	return { fixture, popup: fixture.componentInstance, active, find, text, cells };
}

describe('the extra days arrears choice (XA)', () => {
	it('lists one person’s days, waits for a pick, rings it, and saves it; Back saves nothing', () => {
		const { fixture, popup, active, find, text, cells } = mount();
		// Before it is given anyone, there is no one person to show.
		expect(popup.one()).toBeNull();
		popup.start({ people: [RINA], total: 1, from: '2026-10-01', paidIn: '2026-12' });
		fixture.detectChanges();
		expect(text('#xa_title')).toBe('xa_title_one');
		expect(cells('#xa_day_2026-10-18')).toBe('Sun, 18 Oct xa_rule_fixed 500.00 500.00 —');
		expect(cells('#xa_day_2026-11-15')).toBe('Sun, 15 Nov xa_rule_times 1,066.67 1,133.33 66.66');
		expect(text('#xa_note')).toBe('xa_note_one');
		expect(popup.month('2026-12')).toBe('December 2026');
		// BN-3: the month's name in Bengali, its digits English.
		vi.spyOn(TestBed.inject(TranslocoService), 'getActiveLang').mockReturnValueOnce('bn');
		expect(popup.month('2026-12')).toBe('ডিসেম্বর 2026');
		const save = find<HTMLButtonElement>('#xa_save') as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		popup.save();
		expect(active.close).not.toHaveBeenCalled();
		find('#xa_both')?.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		expect(find('#xa_both')?.closest('.rounded')?.classList.contains('is-chosen')).toBe(true);
		expect(find('#xa_heads')?.closest('.rounded')?.classList.contains('is-chosen')).toBe(false);
		expect(save.disabled).toBe(false);
		find('#xa_heads')?.dispatchEvent(new Event('change'));
		fixture.detectChanges();
		save.click();
		expect(active.close).toHaveBeenCalledWith('heads');
		(fixture.nativeElement.querySelector('.modal-footer .btn-outline') as HTMLButtonElement).click();
		expect(active.dismiss).toHaveBeenCalled();
	});

	it('lists a cycle’s people with their days and both totals, and names how many others it leaves as they are', () => {
		const { fixture, popup, find, text, cells } = mount();
		const bablu: ExtraArrearsPerson = {
			name: 'Bablu Sk',
			headsINR: 1_300,
			extraINR: 43.33,
			extraDays: [
				day({
					pays: [
						{ kind: 'percent', percent: 50 },
						{ kind: 'multiple', times: 1 },
					],
				}),
			],
		};
		popup.start({ people: [RINA, bablu], total: 12, from: '2026-10-01', paidIn: '' });
		fixture.detectChanges();
		expect(popup.one()).toBeNull();
		expect(text('#xa_title')).toBe('xa_title_many');
		// Only days with something to top up are named; two rules on a day are named together.
		expect(popup.days(RINA)).toBe('15 Nov (xa_rule_times)');
		expect(popup.days(bablu)).toBe('15 Nov (xa_rule_percent, xa_rule_times)');
		expect([popup.headsINR(), popup.extraINR()]).toEqual([3_300, 109.99]);
		expect(cells('tbody tr.fw-semibold')).toBe('xa_these 3,300.00 3,409.99');
		expect(text('#xa_note')).toBe('xa_note_many');
		expect(text('#xa_save')).toBe('inc_accept');
		// One person left on the heads is named alone; when the cycle leaves no one, there is no note at all.
		popup.total.set(3);
		fixture.detectChanges();
		expect(text('#xa_note')).toBe('xa_note_many_one');
		popup.total.set(2);
		fixture.detectChanges();
		expect(find('#xa_note')).toBeNull();
	});
});
