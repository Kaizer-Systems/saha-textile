import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { AdvancedDropdown } from './advanced-dropdown';
import bn from '../../../../../public/assets/i18n/bn.json';

const words = bn as unknown as Record<string, string>;

/** The list open, in Bengali, with these rows and the first of them chosen. */
const opened = (rows: Array<{ id: string; name: string }>) => {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: { bn: words },
				translocoConfig: { availableLangs: ['bn'], defaultLang: 'bn' },
			}),
		],
	});
	const fixture = TestBed.createComponent(AdvancedDropdown);
	fixture.componentRef.setInput('options', rows);
	fixture.componentRef.setInput(
		'selectedOption',
		rows.slice(0, 1).map((row) => row.id),
	);
	fixture.detectChanges();
	const root = fixture.nativeElement as HTMLElement;
	const box = root.querySelector<HTMLElement>('.select-category-box')!;
	return { box, search: box.querySelector('input')!.placeholder };
};

describe('AdvancedDropdown in Bengali', () => {
	it('says each of its own words in Bengali, the chosen row apart from the others', () => {
		const { box, search } = opened([
			{ id: 'c1', name: 'Tant' },
			{ id: 'c2', name: 'Jamdani' },
		]);
		expect(search).toBe('এখানে খুঁজুন');
		expect(box.querySelector('.breadcrumb')?.textContent?.trim()).toBe('সব');
		expect([...box.querySelectorAll('.select-btn')].map((row) => row.textContent?.trim())).toEqual([
			'বেছে নেওয়া',
			'বেছে নিন',
		]);
	});

	it('says in Bengali that there is nothing to choose from', () => {
		expect(opened([]).box.querySelector('.breadcrumb')?.textContent?.trim()).toBe('কোনো তথ্য পাওয়া যায়নি।');
	});
});
