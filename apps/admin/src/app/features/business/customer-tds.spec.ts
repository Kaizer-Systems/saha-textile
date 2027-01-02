import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { of, Subject, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { customerTds } from './customer-tds';
import { customerTdsSections, sectionsOn } from './customer-tds.testing';

import type { TdsSectionFromUs } from '@saha-textile/contracts';

/** The section beside "Customer deducted TDS": the day's own, from the dated rule set (2 Jan 2027). */

function box(on: string, answer: (day: string) => Observable<TdsSectionFromUs[]> = (day) => of(sectionsOn(day))) {
	const fromUs = vi.fn(answer);
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({ providers: customerTdsSections(fromUs) });
	const day = signal(on);
	const tds = TestBed.runInInjectionContext(() => customerTds(day));
	const settle = async () => {
		for (let turn = 0; turn < 4; turn += 1) {
			TestBed.tick();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	};
	return { tds, day, fromUs, settle };
}

describe('the section a customer deducted under', () => {
	it('asks nothing before there is a day, then offers that day’s sections with the first one shown', async () => {
		const { tds, day, fromUs, settle } = box('');
		await settle();
		expect([fromUs.mock.calls.length, tds.sections(), tds.key(), tds.saved()]).toEqual([0, [], '', null]);
		day.set('2026-03-31');
		await settle();
		expect(fromUs.mock.calls).toEqual([['2026-03-31']]);
		expect(tds.sections().map(({ code }) => code)).toEqual(['194Q', '194C', '194J']);
		expect([tds.key(), tds.saved()]).toEqual(['purchase_of_goods', { section: '194Q', key: 'purchase_of_goods' }]);
	});

	it('keeps the one picked across 1 April, under the number it has on the new day', async () => {
		const { tds, day, settle } = box('2026-03-31');
		await settle();
		tds.pick('contractor_other_payment');
		expect(tds.saved()).toEqual({ section: '194C', key: 'contractor_other_payment' });
		day.set('2026-04-01');
		await settle();
		expect(tds.saved()).toEqual({ section: '393', key: 'contractor_other_payment' });
	});

	it('gives way to the first when the one picked is not in force on the new day', async () => {
		const { tds, day, settle } = box('2026-03-31', (on) =>
			of(on < '2026-04-01' ? sectionsOn(on) : sectionsOn(on).slice(0, 1)),
		);
		await settle();
		tds.pick('professional_fees');
		day.set('2026-04-01');
		await settle();
		expect(tds.saved()).toEqual({ section: '393', key: 'purchase_of_goods' });
	});

	it('leaves the last sections on the screen while another day’s are read, and saves none of them', async () => {
		const later = new Subject<TdsSectionFromUs[]>();
		const { tds, day, settle } = box('2026-03-31', (on) => (on < '2026-04-01' ? of(sectionsOn(on)) : later));
		await settle();
		day.set('2026-04-01');
		await settle();
		expect([tds.sections().length, tds.key(), tds.saved()]).toEqual([3, 'purchase_of_goods', null]);
		later.next(sectionsOn('2026-04-01'));
		later.complete();
		await settle();
		expect(tds.saved()).toEqual({ section: '393', key: 'purchase_of_goods' });
	});

	it('offers and saves nothing for a day whose sections cannot be read', async () => {
		const { tds, day, settle } = box('2026-03-31', (on) =>
			on < '2026-04-01' ? of(sectionsOn(on)) : throwError(() => new Error('offline')),
		);
		await settle();
		day.set('2026-04-01');
		await settle();
		expect([tds.sections(), tds.saved()]).toEqual([[], null]);
	});
});
