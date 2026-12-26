import { readFileSync } from 'node:fs';

import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { PurchasingGateway } from '@core/purchasing/purchasing.gateway';

import { PayByLawNotice } from './pay-by-law';

import type { PayByLawPaper, SupplierPayByLaw } from '@saha-textile/contracts';

/** What a small supplier's bills say of the last day the law gives to pay them (MSMED Act 2006, s.15), in English. */
const en = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;

const paper = (id: string, over: Partial<PayByLawPaper> = {}): PayByLawPaper => ({
	kind: 'purchaseEntry',
	id,
	number: `PE/${id}`,
	billNumber: `NW-${id}`,
	leftINR: 47_200,
	on: '2026-11-16',
	acceptedOn: '2026-11-01',
	days: 15,
	basis: 'none_agreed',
	state: 'open',
	daysLate: 0,
	...over,
});

async function notice(
	read: Partial<SupplierPayByLaw> | 'fails',
	inputs: { supplierId?: string | null; paperId?: string | null; owed?: boolean } = {},
) {
	TestBed.resetTestingModule();
	const payByLaw = vi.fn(() =>
		read === 'fails'
			? throwError(() => new Error('down'))
			: of({ cover: 'covered', papers: [], lateINR: 0, ...read } as SupplierPayByLaw),
	);
	TestBed.configureTestingModule({
		imports: [
			PayByLawNotice,
			TranslocoTestingModule.forRoot({
				langs: { en },
				translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
				preloadLangs: true,
			}),
		],
		providers: [provideTanStackQuery(new QueryClient()), { provide: PurchasingGateway, useValue: { payByLaw } }],
	});
	const fixture = TestBed.createComponent(PayByLawNotice);
	fixture.componentRef.setInput('supplierId', inputs.supplierId === undefined ? 'sup_a' : inputs.supplierId);
	if (inputs.paperId !== undefined) fixture.componentRef.setInput('paperId', inputs.paperId);
	if (inputs.owed !== undefined) fixture.componentRef.setInput('owed', inputs.owed);
	for (let i = 0; i < 4; i++) {
		fixture.detectChanges();
		await new Promise((resolve) => setTimeout(resolve, 0));
		await fixture.whenStable();
	}
	fixture.detectChanges();
	const box = fixture.nativeElement.querySelector('.alert') as HTMLElement | null;
	return { box, text: box?.textContent?.replace(/\s+/g, ' ').trim() ?? '', payByLaw };
}

describe('one bill', () => {
	it('says the last day before it comes, and why it is that day', async () => {
		const { box, text, payByLaw } = await notice(
			{ papers: [paper('1'), paper('2', { on: '2026-11-30' })] },
			{ paperId: '2' },
		);
		expect(payByLaw).toHaveBeenCalledWith('sup_a');
		expect(box?.classList).toContain('alert-info');
		expect(text).toBe(
			'By law, this bill is to be paid by 30 Nov 2026. A micro or small supplier is to be paid within 15 days of 1 Nov 2026, the day the goods or service were taken: no day is agreed in writing.',
		);
	});

	it('warns when the day is near', async () => {
		const near = await notice({ papers: [paper('1', { state: 'near', basis: 'agreed' })] }, { paperId: '1' });
		expect(near.box?.classList).toContain('alert-warning');
		expect(near.text).toContain('Pay this bill by 16 Nov 2026: it is the last day the law gives.');
		expect(near.text).toContain('the days agreed in writing.');
	});

	it('says when the day has gone by, and what income tax makes of it', async () => {
		const late = paper('1', { state: 'late', daysLate: 4, days: 45, basis: 'most_allowed' });
		const { box, text } = await notice({ papers: [late] }, { paperId: '1' });
		expect(box?.classList).toContain('alert-danger');
		expect(text).toContain('By law, this bill was to be paid by 16 Nov 2026.');
		expect(text).toContain('more was agreed in writing, and this is the most the law allows.');
		expect(text).toContain('Income tax counts it as an expense only in the year it is paid.');
	});

	it('says nothing of a bill already paid, a supplier the time limit does not cover, or when it can’t be read', async () => {
		expect((await notice({ papers: [paper('1')] }, { paperId: 'paid' })).box).toBeNull();
		expect((await notice({ cover: 'size' }, { paperId: '1' })).box).toBeNull();
		expect((await notice({ cover: 'not_asked' }, { paperId: '1', owed: true })).box).toBeNull();
		expect((await notice('fails', { paperId: '1' })).box).toBeNull();
		const nobody = await notice({ papers: [paper('1')] }, { supplierId: null, paperId: '1' });
		expect([nobody.box, nobody.payByLaw.mock.calls]).toEqual([null, []]);
	});
});

describe('a supplier’s bills together', () => {
	it('adds up those past their day', async () => {
		const late = { state: 'late', daysLate: 4 } as const;
		const two = await notice({ papers: [paper('1', late), paper('2', late), paper('3')], lateINR: 94_400 });
		expect(two.box?.classList).toContain('alert-danger');
		expect(two.text).toContain(
			'2 bills, ₹94,400, are past the last day the law gives to pay them. The first was to be paid by 16 Nov 2026.',
		);
		const one = await notice({ papers: [paper('1', late)], lateINR: 47_200 });
		expect(one.text).toContain('1 bill, ₹47,200, is past the last day the law gives to pay it: 16 Nov 2026.');
	});

	it('names the first due when none is late: by the supplier’s own number, else ours', async () => {
		expect((await notice({ papers: [paper('1', { state: 'near' }), paper('2')] })).text).toContain(
			'By law, bill NW-1 (₹47,200 unpaid) is to be paid by 16 Nov 2026.',
		);
		expect((await notice({ papers: [paper('1', { billNumber: '' })] })).text).toContain('By law, bill PE/1 (');
	});

	it('asks for the registration nobody has asked about, only when something is owed', async () => {
		const ask = await notice({ cover: 'not_asked' }, { owed: true });
		expect(ask.box?.classList).toContain('alert-info');
		expect(ask.text).toContain('Nobody has asked this supplier about an Udyam (MSME) registration.');
		expect((await notice({ cover: 'not_asked' })).box).toBeNull();
		expect((await notice({ cover: 'not_registered' }, { owed: true })).box).toBeNull();
	});
});
