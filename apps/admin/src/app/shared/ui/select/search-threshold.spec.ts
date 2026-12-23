import { Component, EnvironmentInjector, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { Select2, Select2Utils, type Select2Data } from 'ng-select2-component';
import { describe, expect, it } from 'vitest';

import { applySearchThreshold, provideSearchThreshold, SEARCH_BOX_FROM } from './search-threshold';

/** Brief "Dropdowns, alerts and screen polish", dd-threshold: the search box from 10 options, a field may override. */
const options = (n: number): Select2Data =>
	Array.from({ length: n }, (_, i) => ({ value: `v${i}`, label: `Option ${i}` }));

@Component({
	imports: [Select2],
	template: `
		<select2
			[data]="data()"
			[minCountForSearch]="own()"
		/>
		<select2 [data]="data()" />
	`,
})
class TwoLists {
	readonly data = signal<Select2Data>(options(9));
	readonly own = signal<number>(0);
}

describe('search box threshold (dd-threshold)', () => {
	it('is 10 options app-wide', () => {
		expect(SEARCH_BOX_FROM).toBe(10);
	});

	it('fills in 10 for a field that names no number (undefined or NaN), from the provider', () => {
		TestBed.configureTestingModule({ providers: [provideSearchThreshold()] });
		TestBed.inject(EnvironmentInjector);
		expect(Select2Utils.isSearchboxHidden(options(9), undefined)).toBe(true);
		expect(Select2Utils.isSearchboxHidden(options(9), NaN)).toBe(true);
		expect(Select2Utils.isSearchboxHidden(options(10), undefined)).toBe(false);
		expect(Select2Utils.isSearchboxHidden(options(10), NaN)).toBe(false);
	});

	it("keeps a field's own number: 0 always, a large number never", () => {
		applySearchThreshold();
		expect(Select2Utils.isSearchboxHidden(options(1), 0)).toBe(false);
		expect(Select2Utils.isSearchboxHidden(options(40), 100)).toBe(true);
		expect(Select2Utils.isSearchboxHidden(options(7), 6)).toBe(false);
	});

	it('takes another app-wide number, applied again over the library rule (not stacked)', () => {
		applySearchThreshold(4);
		expect(Select2Utils.isSearchboxHidden(options(3), undefined)).toBe(true);
		expect(Select2Utils.isSearchboxHidden(options(4), undefined)).toBe(false);
		applySearchThreshold();
		expect(Select2Utils.isSearchboxHidden(options(4), undefined)).toBe(true);
	});

	it('a rendered theme dropdown shows its search box from 10 options, and always when the field says 0', async () => {
		TestBed.configureTestingModule({ imports: [TwoLists], providers: [provideSearchThreshold()] });
		const fixture = TestBed.createComponent(TwoLists);
		fixture.detectChanges();
		await fixture.whenStable();
		const [own, plain] = fixture.debugElement
			.queryAll(By.directive(Select2))
			.map((d) => d.componentInstance as Select2);
		const hidden = (s: Select2) => (s as unknown as { isSearchboxHidden: boolean }).isSearchboxHidden;
		expect(hidden(own)).toBe(false);
		expect(hidden(plain)).toBe(true);
		fixture.componentInstance.data.set(options(10));
		fixture.detectChanges();
		await fixture.whenStable();
		expect(hidden(plain)).toBe(false);
	});
});
