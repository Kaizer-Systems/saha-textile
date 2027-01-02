import type { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { GstReturnsGateway } from '@core/accounts/gst-returns.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { CompanyGateway } from '@core/company/company.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';

import { gstProblemWords, gstRefusalWords } from './gst-returns-page';
import { Gstr1Page } from './gstr1-page';
import { Gstr2bPage, creditText } from './gstr2b-page';
import { Gstr3bPage, gstr3bRows, noGstPurchases, setOffRows } from './gstr3b-page';

const h = vi.hoisted(() => ({
	undone: true as boolean,
	undo: vi.fn(),
	takenBack: true as boolean,
	takeBack: vi.fn(),
	outside: vi.fn(),
}));
vi.mock('../document-undo', async (original) => ({
	...(await original<typeof import('../document-undo')>()),
	askUndo: async (_modals: unknown, _transloco: unknown, ask: { act: (reason: string) => Promise<unknown> }) => {
		h.undo(ask);
		if (h.undone) await ask.act('posted twice');
		return h.undone;
	},
}));
vi.mock('./mark-filed-popup', async (original) => ({
	...(await original<typeof import('./mark-filed-popup')>()),
	askTakeBackFiling: async (_with: unknown, asked: unknown) => {
		h.takeBack(asked);
		return h.takenBack;
	},
}));
vi.mock('./filed-outside-popup', async (original) => ({
	...(await original<typeof import('./filed-outside-popup')>()),
	openFiledOutside: (_modals: unknown, draft: unknown, month: string) => h.outside(draft, month),
}));

/**
 * What a GST return needs beside its own figures: the credit the first one starts from (audit V-01), the grounds a
 * credit is taken back on (C-16), a supplier's note taking credit back (C-15), and its postings or filing undone.
 */

const heads = (igst: number, cgst: number, sgst: number) => ({ igst, cgst, sgst });
const draft = (over: object = {}) => ({
	id: 'd1',
	gstRegistrationId: 'r1',
	gstin: 'TEST-GSTIN',
	returnType: 'GSTR-3B',
	month: '2026-10',
	status: 'prepared',
	version: 3,
	summary: [],
	adjustments: [],
	portal: {},
	...over,
});
const GROUNDS = {
	grounds: [
		{ code: 'blocked', row: 1, name: 'Blocked credit' },
		{ code: 'unpaid', row: 2, name: 'Not paid in time' },
	],
};
const template = {} as never;
const values = (options: unknown) => (options as { value: string }[]).map((one) => one.value);
const down = () => throwError(() => new Error('down')) as never;

async function open<T>(page: Type<T>, over: Record<string, unknown> = {}, value: object = draft()) {
	const step = () => vi.fn((..._args: unknown[]) => of(value) as never);
	const gateway = {
		one: vi.fn(() => of(value) as never),
		changes: vi.fn(() => of({ changed: false, documents: [] }) as never),
		grounds: vi.fn((..._args: unknown[]) => of(GROUNDS) as never),
		opening: vi.fn((..._args: unknown[]) => of({ record: null, books: heads(100, 250, 0) }) as never),
		recordOpening: step(),
		prepare: step(),
		undoPostings: step(),
		twoB: vi.fn(() => of({ version: 5 }) as never),
		decide2b: step(),
		...over,
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const popup = { close: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: GstReturnsGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: {} },
			{ provide: BanksGateway, useValue: { list: () => of({ items: [] }) } },
			{ provide: CompanyGateway, useValue: { registrations: () => of([{ id: 'r1', active: true }]) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: { open: vi.fn(() => popup) } },
			{
				provide: AuthStore,
				useValue: { permissions: () => ['accounts.edit'], administrator: () => true },
			},
			{ provide: ActivatedRoute, useValue: { paramMap: of(convertToParamMap({ id: 'd1' })) } },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						key === 'gstr3b_ground_blocked'
							? 'Blocked by law'
							: params && Object.keys(params).length
								? `${key}(${Object.values(params).join('|')})`
								: key,
					getActiveLang: () => 'en',
				},
			},
		],
	});
	TestBed.overrideComponent(page as Type<unknown>, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(page);
	const settle = async () => {
		for (let i = 0; i < 5; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	return { page: fixture.componentInstance, gateway, notifier, popup, settle };
}

beforeEach(() => {
	h.undone = true;
	h.takenBack = true;
	h.undo.mockClear();
	h.takeBack.mockClear();
	h.outside.mockClear();
});

describe('the rows a return may have or not', () => {
	it('show tables 4(B)(1) to 5.1 when prepared with them: table 5 by value, the others by tax', () => {
		const row = (table: string, taxable: number, tax: number) => ({ table, records: 1, taxable, tax });
		const summary = [row('4B1', 100, 18), row('4D1', 50, 9), row('5', 700, 0), row('5.1', 0, 30)];
		expect(
			gstr3bRows({ summary } as never).filter((one) => ['4B1', '4D1', '5', '5.1'].includes(one.table)),
		).toEqual([
			{ table: '4B1', tax: 18, adjustable: null },
			{ table: '4D1', tax: 9, adjustable: '4D1' },
			{ table: '5', tax: 700, adjustable: null },
			{ table: '5.1', tax: 30, adjustable: '5.1' },
		]);
	});

	it('show credit taken back, tax deposited and interest in the set-off only when there is some', () => {
		const none = heads(0, 0, 0);
		const base = {
			liability: none,
			credit: none,
			igstUsed: none,
			cgstUsed: { igst: 0, cgst: 0 },
			sgstUsed: { igst: 0, sgst: 0 },
			cash: none,
			reverseChargeCash: none,
			carried: none,
		};
		const keys = (over: object) => setOffRows({ ...base, ...over } as never).map((one) => one.key);
		expect(keys({ takenBack: none, deposited: null })).not.toContain('taken_back');
		const all = { takenBack: heads(5, 0, 0), deposited: heads(0, 6, 0), interest: heads(0, 0, 7) };
		expect(keys(all)).toEqual(expect.arrayContaining(['taken_back', 'deposited', 'interest']));
		expect(setOffRows({ ...base, ...all } as never).find((one) => one.key === 'interest')).toEqual({
			key: 'interest',
			...heads(0, 0, 7),
		});
	});

	it('add other States and our State for the purchases with no GST', () => {
		const portal = {
			inward_sup: {
				isup_details: [
					{ ty: 'GST', inter: 100, intra: 50 },
					{ ty: 'NONGST', inter: 0, intra: 7 },
				],
			},
		};
		expect(noGstPurchases(portal)).toEqual({ gst: 150, nonGst: 7 });
		expect(noGstPurchases({})).toEqual({ gst: 0, nonGst: 0 });
	});
});

describe('a GST refusal in words', () => {
	const words = {
		translate: (key: string, params: object) => `${key} ${JSON.stringify(params)}`,
		getActiveLang: () => 'en',
	};

	it('writes the month and both amounts out', () => {
		const refusal = (params: object) => ({
			error: {
				error: {
					issues: [{ code: 'gst_figures_changed:2026-04', message: 'gst_figures_changed:2026-04', params }],
				},
			},
		});
		expect(gstProblemWords(refusal({ used: 12_345, paid: 100 }), words as never)).toContain(
			'"used":"₹123.45","paid":"₹1.00","month":"April 2026"',
		);
		expect(gstProblemWords(refusal({}), words as never)).not.toContain('used');
		expect(gstRefusalWords('gst_figures_changed', words as never)).not.toContain('month');
	});

	it('names the document whose amount says no number', () => {
		const code = 'gst_paper_amount_unreadable';
		const said = (params: object) =>
			gstProblemWords({ error: { error: { issues: [{ code, message: code, params }] } } }, words as never);
		expect(said({ number: 'RS/118', supplier: 'Rang Silks' })).toBe(
			'gst_problem_paper_amount_unreadable {"number":"RS/118","supplier":"Rang Silks"}',
		);
		expect(said({ number: 'RS/118' })).toContain('"supplier":""');
	});
});

describe('a change to credit taken back (C-16)', () => {
	it('names its ground, and only credit of row 2 can be claimed again and only added', async () => {
		const { page, gateway, popup } = await open(Gstr3bPage);
		expect(gateway.grounds).toHaveBeenCalledWith('2026-10');
		expect([page.needsGround(), page.groundOptions().map((one) => one.label)]).toEqual([
			false,
			['Blocked by law', 'Not paid in time'],
		]);
		expect(page.groundName('unknown')).toBe('unknown');
		page.openChange(template, '4D1');
		expect([page.needsGround(), values(page.groundOptions())]).toEqual([true, ['unpaid']]);
		page.changeReason.set('Paid now');
		page.changeCgst.set('-10');
		expect(page.changeReady()).toBe(false);
		page.pickGround({ value: 'unpaid' } as never);
		expect(page.changeReady()).toBe(false);
		page.changeCgst.set('10');
		expect(page.changeReady()).toBe(true);
		await page.saveChange(draft() as never);
		expect(gateway.prepare).toHaveBeenCalledWith(
			expect.objectContaining({
				adjustments: [{ table: '4D1', igst: 0, cgst: 1000, sgst: 0, reason: 'Paid now', reversal: 'unpaid' }],
			}),
		);
		expect(popup.close).toHaveBeenCalledTimes(1);
		page.pickGround({ value: undefined } as never);
		expect(page.changeGround()).toBe('');
	});

	it('has no ground to offer while they can’t be read', async () => {
		const { page } = await open(Gstr3bPage, { grounds: down });
		expect([page.groundOptions(), page.groundName('unpaid')]).toEqual([[], 'unpaid']);
	});
});

describe('the credit the first GSTR-3B starts from (V-01)', () => {
	it('opens with what our books held, and is saved from the last return filed', async () => {
		const { page, gateway, notifier, popup } = await open(Gstr3bPage);
		expect(values(page.basisOptions())).toEqual(['last_return', 'none']);
		page.openOpening(template);
		expect([page.openingBasis(), page.openingPeriod(), page.openingCredit(), page.openingReclaim()]).toEqual([
			'last_return',
			'',
			{ igst: '1', cgst: '2.5', sgst: '0' },
			{ igst: '', cgst: '', sgst: '' },
		]);
		expect(page.openingReady()).toBe(false);
		page.openingPeriod.set('2026-10');
		expect(page.openingReady()).toBe(false);
		page.openingPeriod.set('2026-09');
		expect(page.openingReady()).toBe(true);
		page.setOpening('credit', 'sgst', '3');
		page.setOpening('reclaim', 'igst', 4);
		page.setOpening('reclaim', 'cgst', null);
		await page.saveOpening(draft() as never);
		expect(gateway.recordOpening).toHaveBeenCalledWith({
			gstRegistrationId: 'r1',
			month: '2026-10',
			basis: 'last_return',
			lastPeriod: '2026-09',
			credit: heads(100, 250, 300),
			toReclaim: heads(400, 0, 0),
			expectedUpdatedAt: null,
		});
		expect(notifier.showSuccess.mock.calls.map((call) => call[0])).toEqual([
			'gstr3b_opening_saved',
			'gst_done_prepared',
		]);
		expect([popup.close.mock.calls.length, gateway.prepare.mock.calls.length]).toEqual([1, 1]);
	});

	it('opens with what was recorded, starts from nothing when there was no return, and stays open when refused', async () => {
		const record = {
			basis: 'none',
			lastPeriod: '2026-08',
			credit: heads(700, 0, 0),
			toReclaim: heads(0, 0, 200),
			at: '2026-11-05T06:00:00.000Z',
		};
		const { page, gateway, popup } = await open(Gstr3bPage, { opening: () => of({ record, books: null }) });
		page.openOpening(template);
		expect([
			page.openingBasis(),
			page.openingPeriod(),
			page.openingCredit().igst,
			page.openingReclaim().sgst,
		]).toEqual(['none', '2026-08', '7', '2']);
		expect(page.openingReady()).toBe(true);
		gateway.recordOpening.mockReturnValueOnce(down());
		await page.saveOpening(draft() as never);
		expect([popup.close.mock.calls.length, gateway.prepare.mock.calls.length]).toEqual([0, 0]);
		await page.saveOpening(draft() as never);
		expect(gateway.recordOpening).toHaveBeenLastCalledWith(
			expect.objectContaining({
				lastPeriod: null,
				credit: heads(0, 0, 0),
				toReclaim: heads(0, 0, 0),
				expectedUpdatedAt: record.at,
			}),
		);
		page.pickBasis({ value: 'last_return' } as never);
		expect(page.openingBasis()).toBe('last_return');
		page.pickBasis({ value: 'none' } as never);
		expect(page.openingBasis()).toBe('none');
	});

	it('is saved with no pop-up open too, and knows no month before the return is read', async () => {
		const { page, gateway } = await open(Gstr3bPage, { one: down });
		page.openingPeriod.set('2026-09');
		expect(page.openingReady()).toBe(false);
		page.openOpening(template);
		expect(page.openingCredit()).toEqual({ igst: '', cgst: '', sgst: '' });
		await (await open(Gstr3bPage, { recordOpening: gateway.recordOpening })).page.saveOpening(draft() as never);
		expect(gateway.recordOpening).toHaveBeenCalledTimes(1);
	});
});

describe('what a return says and undoes', () => {
	it('names table 5’s value, what a credit is on, and whether a head holds anything', async () => {
		const { page } = await open(Gstr3bPage);
		expect(page.noGst(draft() as never)).toEqual({ gst: '₹0.00', nonGst: '₹0.00' });
		expect([
			page.hasAny(null),
			page.hasAny(heads(0, 0, 0)),
			page.hasAny(heads(0, 1, 0)),
			page.hasAny(heads(0, 0, 1)),
		]).toEqual([false, false, true, true]);
		expect(page.refusalWords('gst_nothing')).toBe('gst_problem_failed');
	});

	for (const [name, kind] of [
		['GSTR-3B', Gstr3bPage],
		['GSTR-1', Gstr1Page],
	] as const)
		it(`takes back the postings and the filing of a ${name}, or leaves them when declined`, async () => {
			const { page, gateway, notifier } = await open<Gstr3bPage | Gstr1Page>(
				kind as Type<Gstr3bPage | Gstr1Page>,
			);
			await page.undoPostings(draft() as never);
			expect(h.undo).toHaveBeenCalledWith(expect.objectContaining({ params: { month: '2026-10' } }));
			expect(gateway.undoPostings).toHaveBeenCalledWith('d1', { reason: 'posted twice', version: 3 });
			expect(notifier.showSuccess).toHaveBeenLastCalledWith('undo_done');
			await page.takeBackFiling(draft() as never);
			expect(h.takeBack).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1', monthName: 'October 2026' }));
			expect(notifier.showSuccess).toHaveBeenLastCalledWith('gst_filing_taken_back');
			h.undone = false;
			h.takenBack = false;
			await page.undoPostings(draft() as never);
			await page.takeBackFiling(draft() as never);
			expect(notifier.showSuccess).toHaveBeenCalledTimes(2);
			page.openOutside(draft() as never);
			expect(h.outside).toHaveBeenCalledWith(expect.objectContaining({ id: 'd1' }), 'October 2026');
			expect(page.refusalWords('gst_nothing')).toBe('gst_problem_failed');
		});
});

describe('a supplier’s note taking credit back (C-15)', () => {
	it('starts from what was said, else the most it can be, and is sent in paise', async () => {
		const { page, gateway, popup } = await open(Gstr2bPage);
		expect([creditText(heads(0, 25, 25)), creditText(heads(-200, 0, 0)), page.monthWords('2026-11')]).toEqual([
			'₹0.50',
			'−₹2.00',
			'November 2026',
		]);
		const row = { key: 'k1', giveBack: null, mostBack: heads(0, 900, 900) } as never;
		page.openBack(template, { key: 'k0', giveBack: null, mostBack: null } as never);
		expect(page.back()).toEqual({ igst: '0', cgst: '0', sgst: '0' });
		page.openBack(template, { key: 'k0', giveBack: heads(100, 0, 0), mostBack: heads(900, 0, 0) } as never);
		expect(page.back().igst).toBe('1');
		page.openBack(template, row);
		expect([page.backRow(), page.back()]).toEqual([row, { igst: '0', cgst: '9', sgst: '9' }]);
		page.setBack('cgst', '1,0 5.5');
		page.setBack('sgst', null);
		page.setBack('igst', 'x');
		gateway.decide2b.mockReturnValueOnce(down());
		await page.saveBack(row);
		expect(popup.close).not.toHaveBeenCalled();
		await page.saveBack(row);
		expect(gateway.decide2b).toHaveBeenLastCalledWith(
			expect.objectContaining({ key: 'k1', action: 'accept', giveBack: heads(0, 10_550, 0), version: 5 }),
		);
		expect(popup.close).toHaveBeenCalledTimes(1);
	});

	it('names the bill it was set against only when that is one it can be on', async () => {
		const { page } = await open(Gstr2bPage);
		const tie = { how: 'said', billId: 'b1', choices: [{ billId: 'b1', number: 'T/1' }] };
		expect([page.noteBillNumber(tie as never), page.noteBillNumber({ ...tie, billId: 'b2' } as never)]).toEqual([
			'T/1',
			null,
		]);
	});
});
