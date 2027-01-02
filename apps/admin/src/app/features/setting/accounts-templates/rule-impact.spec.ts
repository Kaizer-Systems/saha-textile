import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { afterEach, describe, expect, it } from 'vitest';

import { shippedWords } from '@core/accounts/shipped-words.testing';
import { setDateLanguage } from '@core/i18n/date-language';

import { RuleImpactList } from './rule-impact';

import type { RuleEntryRef, RuleImpactAnswer } from '@saha-textile/contracts';

/** SA-04: the documents a newer version of a rule set would change. */

const ref = (version: number, over: Partial<RuleEntryRef> = {}): RuleEntryRef => ({
	setCode: 'RS-TDS',
	version,
	entry: 0,
	key: 'contractor_other',
	code: '393',
	from: '2026-04-01',
	...over,
});
const row = (over: Partial<RuleImpactAnswer['documents'][number]> = {}): RuleImpactAnswer['documents'][number] => ({
	documentType: 'paymentVoucher',
	documentId: 'pv_1',
	number: 'PV/26-27/000003',
	date: '2026-04-20',
	used: ref(1),
	usedName: 'Contractor, others',
	wouldUse: ref(2),
	wouldUseName: 'Contractor, others',
	...over,
});
const answer = (over: Partial<RuleImpactAnswer> = {}): RuleImpactAnswer => ({
	setCode: 'RS-TDS',
	version: 2,
	documents: [],
	keptLocked: 0,
	listed: true,
	...over,
});

function shown(impact: RuleImpactAnswer, lang: 'en' | 'bn' = 'en') {
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			RuleImpactList,
			TranslocoTestingModule.forRoot({
				langs: { [lang]: shippedWords(lang, /^(au_impact_|accounts_doc_|number$|date$)/) },
				translocoConfig: { availableLangs: [lang], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [provideRouter([])],
	});
	const fixture = TestBed.createComponent(RuleImpactList);
	fixture.componentRef.setInput('impact', impact);
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
	return {
		el,
		text: clean(el.textContent),
		cells: [...el.querySelectorAll('tbody tr')].map((tr) =>
			[...tr.querySelectorAll('td')].map((td) => clean(td.textContent)),
		),
		links: [...el.querySelectorAll('tbody a')].map((a) => a.getAttribute('href')),
	};
}

afterEach(() => setDateLanguage('en'));

describe('the documents a newer rule set version would change', () => {
	it('lists each with the entry it was worked out with and the one it would use, its number opening it', () => {
		const page = shown(
			answer({
				documents: [
					row(),
					row({ documentId: 'pv_2', number: null, date: '2026-05-02', wouldUse: null, wouldUseName: null }),
					// A supplier payment has no page of its own; an entry its version no longer has goes by its key.
					row({
						documentType: 'supplierPayment',
						documentId: 'pay_1',
						number: 'PE/26-27/000009',
						used: ref(1, { key: 'goods_bought', code: '' }),
						usedName: null,
					}),
				],
				keptLocked: 3,
			}),
		);
		expect(page.text).toContain('Documents this would change (3)');
		expect(page.cells).toEqual([
			[
				'Payment voucher',
				'PV/26-27/000003',
				'20 Apr 2026',
				'393 Contractor, others · from 1 Apr 2026 (v1)',
				'393 Contractor, others · from 1 Apr 2026 (v2)',
			],
			['Payment voucher', '—', '2 May 2026', '393 Contractor, others · from 1 Apr 2026 (v1)', 'None in v2'],
			[
				'Supplier payment',
				'PE/26-27/000009',
				'20 Apr 2026',
				'goods_bought · from 1 Apr 2026 (v1)',
				'393 Contractor, others · from 1 Apr 2026 (v2)',
			],
		]);
		expect(page.links).toEqual(['/accounts/payment-vouchers/pv_1', '/accounts/payment-vouchers/pv_2']);
		expect(page.text).toContain('3 documents in filed or locked periods keep their figures.');
		expect(page.text).toContain('Installing changes no document by itself');
	});

	it('says none only when the documents can be listed, and that they can’t be when they can’t', () => {
		const none = shown(answer({ keptLocked: 1 }));
		expect(none.text).toContain('Documents this would change: none.');
		expect(none.text).toContain('1 document in a filed or locked period keeps its figures.');
		expect(none.text).not.toContain('Installing changes no document by itself');
		const unlisted = shown(answer({ listed: false }));
		expect(unlisted.text).toContain('can’t be listed yet'.replace('’', "'"));
		expect(unlisted.text).not.toContain('none');
		expect(unlisted.el.querySelector('#au_impact_kept')).toBeNull();
	});

	it('says it in Bengali too', () => {
		setDateLanguage('bn');
		const page = shown(answer({ documents: [row({ wouldUse: null, wouldUseName: null })], keptLocked: 2 }), 'bn');
		expect(page.text).toContain('এতে যে নথিগুলো বদলাবে (1)');
		expect(page.cells[0]?.at(-1)).toBe('v2-এ নেই');
		expect(page.text).toContain('সময়ের 2টি নথির অঙ্ক');
	});
});
