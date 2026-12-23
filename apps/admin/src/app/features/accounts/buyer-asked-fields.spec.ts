import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { BuyerAskedFields } from './buyer-asked-fields';

/** Owner, 7 Dec 2026: "How the buyer asked" and "Their words" under the wallet choice, as drawn. */
describe('the buyer’s request fields', () => {
	it('draws both required fields with the four ways to ask, under its popup’s own ids, and keeps what is typed', async () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			imports: [BuyerAskedFields, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		});
		const fixture = TestBed.createComponent(BuyerAskedFields);
		fixture.componentRef.setInput('prefix', 'cn');
		fixture.detectChanges();
		await fixture.whenStable();
		const el = fixture.nativeElement as HTMLElement;
		expect(el.querySelectorAll('.required-dot')).toHaveLength(2);
		const select = el.querySelector<HTMLSelectElement>('#cn_asked_how');
		const words = el.querySelector<HTMLInputElement>('#cn_asked_words');
		expect([...(select?.options ?? [])].map((o) => o.value)).toEqual([
			'',
			'whatsapp',
			'email',
			'phone',
			'in_store',
		]);
		expect(el.querySelector('.help-text')?.textContent).toContain('rf_asked_words_help');
		if (!select || !words) throw new Error('fields missing');
		select.value = 'email';
		select.dispatchEvent(new Event('change'));
		words.value = 'Keep it in my wallet';
		words.dispatchEvent(new Event('input'));
		fixture.detectChanges();
		expect([fixture.componentInstance.how(), fixture.componentInstance.words()]).toEqual([
			'email',
			'Keep it in my wallet',
		]);
	});
});
