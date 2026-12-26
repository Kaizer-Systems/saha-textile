import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { OpeningPayTable, openingPayKept, openingPayReady } from './opening-pay-table';

import type { EmployeeWriteInput, OpeningPaySetup } from '@saha-textile/contracts';

/** GL-1: pay from before the books start, typed a column a month on the employee form. */
type Value = EmployeeWriteInput['openingPay'];

const SETUP: OpeningPaySetup = {
	booksStartOn: '2026-07-01',
	year: '2026-27',
	months: ['2026-04', '2026-05', '2026-06'],
	broughtIn: { people: 2, grossPaise: 150_000_00, tdsPaise: 1_000_00 },
	books: { salariesPaise: 150_000_00, tdsPayablePaise: 0 },
};

function mount(setup: OpeningPaySetup | null, roll: { joinedOn: string; leftOn?: string | null }, value?: Value) {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			OpeningPayTable,
			TranslocoTestingModule.forRoot({
				langs: { en: {} },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [provideRouter([])],
	});
	const fixture = TestBed.createComponent(OpeningPayTable);
	let kept: Value = value;
	const give = () => {
		fixture.componentRef.setInput('setup', setup);
		fixture.componentRef.setInput('joinedOn', roll.joinedOn);
		fixture.componentRef.setInput('leftOn', roll.leftOn ?? null);
		fixture.componentRef.setInput('value', kept);
		fixture.detectChanges();
	};
	fixture.componentInstance.valueChange.subscribe((next) => {
		kept = next;
		give();
	});
	give();
	const el = (selector: string) => fixture.nativeElement.querySelector(selector) as HTMLElement | null;
	return { table: fixture.componentInstance, el, value: () => kept };
}

describe('pay from before the books start (GL-1)', () => {
	it('asks for the months the person was employed in, and saves only those with pay typed', () => {
		const { table, el, value } = mount(SETUP, { joinedOn: '2026-05-10' });
		expect(table.months()).toEqual(['2026-05', '2026-06']);
		expect(el('#emp_op_note')).toBeNull();
		table.setHead('2026-05', 'basic', '20000');
		table.setHead('2026-05', 'hra', '8000.5');
		// Joined on 10 May: 22 days of it.
		expect(table.figure('2026-05', 'paidDays')).toBe(22);
		table.setFigure('2026-05', 'tdsINR', '500');
		// Clearing the pay to type it again keeps the month's other figures.
		table.setHead('2026-06', 'basic', '20000');
		table.setFigure('2026-06', 'pfINR', '1800');
		table.setHead('2026-06', 'basic', null);
		expect(table.figure('2026-06', 'pfINR')).toBe(1_800);
		expect(openingPayKept(value()).map((o) => [o.year, o.months.map((m) => m.month)])).toEqual([
			['2026-27', ['2026-05']],
		]);
		expect(openingPayReady(value())).toBe(false);
		table.setNote('Old payroll, May');
		expect(openingPayReady(value())).toBe(true);
		expect(table.gross('2026-05')).toContain('28,000.50');
		expect(el('#emp_op_total')).not.toBeNull();
	});

	it('fills the other months like the first, each for its own days', () => {
		const { table, el, value } = mount(SETUP, { joinedOn: '2025-01-01', leftOn: '2026-06-20' });
		expect(el('#emp_op_copy')).toBeNull();
		table.setHead('2026-04', 'basic', 30_000);
		table.setFigure('2026-04', 'ptINR', 200);
		(el('#emp_op_copy') as HTMLButtonElement).click();
		const months = value()?.[0]?.months ?? [];
		expect(months.map((m) => [m.month, m.paidDays, m.heads.basic, m.ptINR])).toEqual([
			['2026-04', 30, 30_000, 200],
			['2026-05', 31, 30_000, 200],
			['2026-06', 20, 30_000, 200],
		]);
		// Paid for part of the first month: the others start with the same days, never more than they were employed.
		table.setFigure('2026-04', 'paidDays', 25);
		table.copyFirst();
		expect(value()?.[0]?.months.map((m) => m.paidDays)).toEqual([25, 25, 20]);
	});

	it('says when a month deducts more than it paid, and cannot be saved', () => {
		const { table, el, value } = mount(SETUP, { joinedOn: '2025-01-01' });
		table.setHead('2026-04', 'basic', 1_000);
		table.setNote('Old payroll');
		table.setFigure('2026-04', 'tdsINR', 1_000);
		expect([table.over('2026-04'), openingPayReady(value())]).toEqual([false, true]);
		table.setFigure('2026-04', 'pfINR', 1);
		expect([table.over('2026-04'), openingPayReady(value())]).toEqual([true, false]);
		expect(el('#emp_op_gross_2026-04 small')?.textContent).toContain('payroll_opening_pay_over');
	});

	it('has no month to copy or fill until the person and the months are known, and keeps a figure typed before any pay', () => {
		const unread = mount(null, { joinedOn: '2026-05-10' });
		expect([unread.table.months(), unread.table.copyFrom()]).toEqual([[], null]);
		unread.table.copyFirst();
		expect(unread.value()).toBeUndefined();
		unread.table.setNote('Old payroll');
		expect(unread.value()).toEqual([]);
		expect(mount(SETUP, { joinedOn: '' }).table.months()).toEqual([]);
		const { table } = mount(SETUP, { joinedOn: '2026-05-10' });
		table.setFigure('2026-05', 'ptINR', 'x');
		expect([table.figure('2026-05', 'ptINR'), table.figure('2026-05', 'paidDays')]).toEqual([0, 22]);
	});

	it('shows nothing when the books start with the year, and sends to Company while no day is set', () => {
		expect(mount({ ...SETUP, months: [] }, { joinedOn: '2025-01-01' }).el('*')).toBeNull();
		expect(mount(null, { joinedOn: '2025-01-01' }).el('*')).toBeNull();
		const unset = mount({ ...SETUP, booksStartOn: null, year: null, months: [] }, { joinedOn: '2025-01-01' });
		expect(unset.el('a[href="/setting/company"]')).not.toBeNull();
		expect(openingPayReady(undefined)).toBe(true);
	});
});
