// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';
import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { istDay } from '@saha-textile/core-domain/days';
import { of, throwError, type Observable } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { BusinessesGateway } from '@core/business/businesses.gateway';
import { dayRules } from '@core/date-rules/day-rules.testing';

import { BusinessSetOffPopup, oldestFirst } from './business-setoff-popup';
import { setOffProblem } from './business-setoff-words';
import { customerTdsSections } from './customer-tds.testing';

import type { Business, SetOffChoices } from '@saha-textile/contracts';

/** Recording a set-off (owner, 25 Dec 2026): what it settles on both sides, its day, its TDS and its refusals. */

const words = (key: string, params?: Record<string, unknown>) =>
	params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key;
/** Words the language files hold: a refusal with none falls to the general one. */
const HELD = new Set(['biz_setoff_moreThanLeft', 'undo_problem_undo_in_future', 'biz_setoff_moreThanSmallerBalance']);
const translate = (key: string, params?: Record<string, unknown>) =>
	key.startsWith('biz_setoff_') || key.startsWith('undo_problem_')
		? HELD.has(key) || !REFUSAL_LIKE.test(key)
			? words(key, params) === key
				? `${key}!`
				: words(key, params)
			: key
		: words(key, params);
const REFUSAL_LIKE = /_(nobody_wrote_this)$/;

const STANDING = {
	mode: 'agreement',
	reference: 'STS/1',
	signedOn: '2026-01-01',
	validUntil: null,
	mediaId: 'med_1',
} as const;
const business = (over: Partial<Business> = {}): Business =>
	({ id: 'biz_1', legalName: 'Roy Textiles LLP', setOff: STANDING, ...over }) as unknown as Business;

const bill = (id: string, leftINR: number, leftBeforeGstINR = leftINR) => ({
	kind: 'purchaseEntry' as const,
	id,
	number: `PE/${id}`,
	billNumber: `B-${id}`,
	date: '2026-11-01',
	dueOn: '2026-12-01',
	leftINR,
	leftBeforeGstINR,
});
const order = (id: string, leftINR: number) => ({
	orderId: id,
	orderNumber: `ST-${id}`,
	invoiceNumbers: [`INV/${id}`, `INV/${id}b`],
	date: '2026-11-02',
	dueOn: null,
	leftINR,
});
const choices = (over: Partial<SetOffChoices> = {}): SetOffChoices => ({
	on: '2026-12-25',
	bills: [bill('1', 1_180, 1_000), bill('2', 2_360, 2_000)],
	orders: [order('1', 3_000), order('2', 4_000)],
	leftOut: [],
	owesUsINR: 7_000,
	weOweINR: 3_540,
	advanceINR: 0,
	mostINR: 3_540,
	...over,
});
const refused = (code: string, params: Record<string, string | number> = {}) =>
	throwError(() => ({ status: 409, error: { issues: [{ code, message: code, path: 'amountINR', params }] } }));

function popup(answer: () => Observable<SetOffChoices> = () => of(choices())) {
	const gateway = {
		setOffChoices: vi.fn((_id: string, _on: string) => answer()),
		recordSetOff: vi.fn((_id: string, _body: unknown): Observable<unknown> => of([{ id: 'led_1' }])),
	};
	const modal = { close: vi.fn(), dismiss: vi.fn() };
	const picker = { start: vi.fn() };
	let picked: Promise<unknown> = Promise.resolve([{ assetId: 'med_2', name: 'letter.pdf' }]);
	const modals = { open: vi.fn(() => ({ componentInstance: picker, result: picked })) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			dayRules(TODAY).provider,
			{ provide: BusinessesGateway, useValue: gateway },
			{ provide: NgbActiveModal, useValue: modal },
			{ provide: NgbModal, useValue: modals },
			{ provide: TranslocoService, useValue: { translate } },
			customerTdsSections(),
		],
	});
	TestBed.overrideComponent(BusinessSetOffPopup, { set: { imports: [], template: '' } });
	const c = TestBed.createComponent(BusinessSetOffPopup).componentInstance;
	return { c, gateway, modal, modals, picks: (value: Promise<unknown>) => (picked = value) };
}
const TODAY = istDay(new Date());
const amounts = (c: BusinessSetOffPopup, key: 'bills' | 'orders') => c.shares()[key].map((row) => row.amount);

/** Opened on a business, then on the day its box fills in. */
async function open(c: BusinessSetOffPopup, of_: Business, day = TODAY): Promise<void> {
	await c.start(of_);
	c.setDay(day);
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('what a set-off settles', () => {
	it('offers the smaller side, filled the oldest first on both, and sends an untouched split to be filled there', async () => {
		const { c, gateway, modal } = popup();
		expect([c.loaded(), c.owesUs(), c.weOwe(), c.limit(), c.agreementLine(), c.canSave()]).toEqual([
			false,
			0,
			0,
			0,
			'',
			false,
		]);
		await c.save();
		await open(c, business());
		expect(gateway.setOffChoices).toHaveBeenCalledWith('biz_1', TODAY);
		expect([c.amount(), c.limit(), c.agreementLine()]).toEqual(['3540', 3_540, 'STS/1']);
		expect([amounts(c, 'bills'), amounts(c, 'orders')]).toEqual([
			['1180', '2360'],
			['3000', '540'],
		]);
		expect(c.shares().orders[0]?.sub).toBe('INV/1, INV/1b');
		expect([c.afterUs(), c.afterThem(), c.tdsBase(), c.splitProblem()]).toEqual([3_460, 0, 3_000, null]);
		c.setAmount('1000');
		expect([amounts(c, 'bills'), amounts(c, 'orders'), c.afterThem()]).toEqual([['1000', ''], ['1000', ''], 2_540]);
		expect(c.canSave()).toBe(false);
		c.note.set(' Agreed on call ');
		expect(c.canSave()).toBe(true);
		await c.save();
		expect(gateway.recordSetOff.mock.calls[0]?.[1]).toEqual({
			requestKey: expect.stringMatching(/^setoff/),
			amountINR: 1_000,
			basis: { kind: 'standingAgreement' },
			note: 'Agreed on call',
			on: TODAY,
			bills: [],
			orders: [],
			tds: null,
			tdsDeducted: null,
		});
		expect(modal.close).toHaveBeenCalledWith(true);
	});

	it('keeps a split changed by hand, says when it does not add up, and sends it as picked', async () => {
		const { c, gateway } = popup();
		await open(c, business());
		c.note.set('Agreed on call');
		c.setAmount('1000');
		c.setShare('bills', 0, '');
		expect(c.splitProblem()).toBe('biz_setoff_split_bills(₹0|₹1,000)');
		expect(c.canSave()).toBe(false);
		c.setShare('bills', 1, '1000');
		expect(c.splitProblem()).toBeNull();
		c.setShare('orders', 0, '3000.01');
		expect(c.splitProblem()).toBe('biz_setoff_split_over!');
		c.setShare('orders', 0, 'x');
		expect(c.splitProblem()).toBe('biz_setoff_split_over!');
		c.setShare('orders', 0, '400');
		expect(c.splitProblem()).toBe('biz_setoff_split_orders(₹400|₹1,000)');
		c.setShare('orders', 1, '600');
		// Another amount no longer refills what was changed by hand.
		c.setAmount('1000.00');
		expect([amounts(c, 'bills'), amounts(c, 'orders')]).toEqual([
			['', '1000'],
			['400', '600'],
		]);
		await c.save();
		expect(gateway.recordSetOff.mock.calls[0]?.[1]).toMatchObject({
			bills: [{ kind: 'purchaseEntry', id: '2', amountINR: 1_000 }],
			orders: [
				{ orderId: '1', amountINR: 400 },
				{ orderId: '2', amountINR: 600 },
			],
		});
	});

	it('says nothing about the split while the amount itself is wrong', async () => {
		const { c } = popup();
		await open(c, business());
		c.note.set('Agreed');
		for (const wrong of ['', '0', 'x', '3540.01']) {
			c.setAmount(wrong);
			expect([c.splitProblem(), c.canSave()]).toEqual([null, false]);
		}
		expect(c.afterUs()).toBe(3_459.99);
		c.setAmount('');
		expect([c.afterUs(), c.afterThem()]).toEqual([7_000, 3_540]);
	});

	it('names the papers left out, and why', async () => {
		const { c } = popup(() =>
			of(
				choices({
					leftOut: [
						{ id: 'a', number: 'ST-9', why: 'currency' },
						{ id: 'b', number: 'PE/8', why: 'after_day' },
						{ id: 'c', number: 'PE/9', why: 'after_day' },
					],
				}),
			),
		);
		expect(c.leftOutLines()).toEqual([]);
		await open(c, business());
		expect(c.leftOutLines()).toEqual([
			'biz_setoff_left_out_currency(ST-9)',
			'biz_setoff_left_out_after_day(PE/8, PE/9)',
		]);
		expect([c.day(null), c.day('2026-12-01')]).toEqual(['—', '1 Dec 2026']);
		expect(c.shareLabel(c.shares().bills[0] as never)).toBe('biz_col_this_setoff PE/1');
	});

	it('says under a bill from before the books that it is an opening balance, not its number twice', async () => {
		const old = { ...bill('3', 700), kind: 'openingBill' as const, number: 'SW/77', billNumber: 'SW/77' };
		const due = { ...order('3', 900), orderNumber: 'ST/41', invoiceNumbers: ['ST/41'], opening: true as const };
		const { c } = popup(() => of(choices({ bills: [bill('1', 1_180), old], orders: [order('1', 3_000), due] })));
		await open(c, business());
		expect(c.shares().bills.map((row) => [row.number, row.sub])).toEqual([
			['PE/1', 'B-1'],
			['SW/77', 'biz_opening_balance'],
		]);
		expect(c.shares().orders.map((row) => [row.number, row.sub])).toEqual([
			['ST-1', 'INV/1, INV/1b'],
			['ST/41', 'biz_opening_balance'],
		]);
	});

	it('fills the oldest first to the paisa', () => {
		const rows = [bill('1', 0.1), bill('2', 0.2), bill('3', 5)].map((row) => ({
			...row,
			key: row.id,
			sub: '',
			amount: 'x',
		}));
		expect(oldestFirst(rows, 0.3).map((row) => row.amount)).toEqual(['0.1', '0.2', '']);
		expect(oldestFirst(rows, -1).map((row) => row.amount)).toEqual(['', '', '']);
	});
});

describe('the day and the TDS of a set-off', () => {
	it('reads the papers of the day picked again, keeping an amount that was typed', async () => {
		const { c, gateway } = popup();
		await open(c, business());
		c.setAmount('500');
		gateway.setOffChoices.mockReturnValueOnce(of(choices({ on: '2026-11-10', orders: [order('1', 300)] })));
		c.setDay('2026-11-10');
		expect(c.loaded()).toBe(false);
		await vi.waitFor(() => expect(c.loaded()).toBe(true));
		expect([c.amount(), amounts(c, 'orders'), gateway.setOffChoices.mock.calls.at(-1)]).toEqual([
			'500',
			['300'],
			['biz_1', '2026-11-10'],
		]);
		c.setDay('');
		expect([c.loaded(), gateway.setOffChoices.mock.calls.length, c.agreement()]).toEqual([false, 2, STANDING]);
	});

	it('tells the signed copy’s calendar the day it is for, once there is one', () => {
		const { c } = popup();
		expect(c.setOffDay()).toEqual([{ event: 'set_off', on: null }]);
		c.on.set('2026-11-10');
		expect(c.setOffDay()).toEqual([{ event: 'set_off', on: '2026-11-10' }]);
	});

	it('drops the answer for a day that is no longer the one picked', async () => {
		const { c } = popup();
		await c.start(business());
		c.setDay(TODAY);
		c.on.set('2026-11-10');
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(c.loaded()).toBe(false);
	});

	it('takes the TDS from what we owe: the bills are settled by both', async () => {
		const { c, gateway } = popup();
		await open(c, business());
		c.note.set('Agreed');
		c.pickTds({ key: 'contractor', baseINR: 3_000, amountINR: 60 });
		expect([c.limit(), c.amount(), amounts(c, 'bills'), amounts(c, 'orders')]).toEqual([
			3_480,
			'3480',
			['1180', '2360'],
			['3000', '480'],
		]);
		// The base stays what the bills settled come to before GST: it does not fall with the amount.
		expect(c.tdsBase()).toBe(3_000);
		await c.save();
		expect(gateway.recordSetOff.mock.calls[0]?.[1]).toMatchObject({
			amountINR: 3_480,
			tds: { key: 'contractor', baseINR: 3_000 },
		});
		// A smaller amount typed by hand stays; one that no longer fits beside the TDS is lowered to the most.
		c.setAmount('1000');
		c.pickTds({ key: 'contractor', baseINR: 1_000, amountINR: 20 });
		expect([c.amount(), amounts(c, 'bills')]).toEqual(['1000', ['1020', '']]);
		c.setAmount('3520');
		c.pickTds({ key: 'contractor', baseINR: 1_000, amountINR: 30 });
		expect(c.amount()).toBe('3510');
		c.setAmount('');
		c.pickTds(null);
		expect([c.amount(), c.tdsBase()]).toEqual(['', 0]);
		c.setAmount('1000');
		for (const waits of ['pick', 'answer'] as const) {
			c.tdsAsking.set(waits);
			expect(c.canSave()).toBe(false);
		}
	});
});

describe('the agreement behind a set-off', () => {
	it('names a standing agreement with its end, and asks a one-off for its signed copy, number and day', async () => {
		const { c, gateway, modals, picks } = popup();
		await open(c, business({ setOff: { ...STANDING, validUntil: '2099-12-31' } } as never));
		expect(c.agreementLine()).toBe('biz_setoff_agreement_line(STS/1|31 Dec 2099)');
		await open(c, business({ setOff: { mode: 'never' } } as never));
		c.note.set('Agreed on call');
		expect([c.agreementLine(), c.canSave()]).toEqual(['', false]);
		await c.pickCopy();
		expect(c.signedCopy()).toEqual({ assetId: 'med_2', name: 'letter.pdf' });
		for (const nothing of [Promise.reject(new Error('closed')), Promise.resolve([])]) {
			nothing.catch(() => undefined);
			void picks(nothing);
			await c.pickCopy();
		}
		expect([modals.open.mock.calls.length, c.signedCopy()?.assetId]).toEqual([3, 'med_2']);
		c.letter.set(' L/1 ');
		expect(c.canSave()).toBe(false);
		c.signedOn.set('2026-12-01');
		expect(c.canSave()).toBe(true);
		await c.save();
		expect(gateway.recordSetOff.mock.calls[0]?.[1]).toMatchObject({
			basis: { kind: 'oneOff', reference: 'L/1', signedOn: '2026-12-01', mediaId: 'med_2' },
		});
	});
});

describe('a set-off that is refused', () => {
	it('says why in words, when it is read and when it is saved', async () => {
		const { c, gateway, modal } = popup();
		gateway.setOffChoices.mockReturnValueOnce(refused('setoff_moreThanLeft'));
		await open(c, business());
		expect([c.error(), c.loaded(), c.sides().map((side) => side.rows.length)]).toEqual([
			'biz_setoff_moreThanLeft!',
			false,
			[0, 0],
		]);
		await open(c, business());
		expect(c.error()).toBeNull();
		c.note.set('Agreed');
		gateway.recordSetOff.mockReturnValueOnce(
			refused('setoff_moreThanSmallerBalance', { receivableINR: 100, payableINR: 40 }),
		);
		await c.save();
		expect([c.error(), c.busy(), modal.close.mock.calls.length]).toEqual([
			'biz_setoff_moreThanSmallerBalance(₹100|₹40)',
			false,
			0,
		]);
	});

	it('takes the undo’s and the books’ own words, and the general ones for the rest', () => {
		const transloco = { translate } as unknown as TranslocoService;
		const say = (code: string) => {
			let error: unknown;
			refused(code).subscribe({ error: (value: unknown) => (error = value) });
			return setOffProblem(transloco, error);
		};
		expect(say('undo_in_future')).toBe('undo_problem_undo_in_future!');
		expect(setOffProblem(transloco, new Error('down'))).toBe('ord_action_failed');
	});

	it('settles their orders by the TDS they deducted too: the most, both splits, what is left and what is sent', async () => {
		const { c, gateway } = popup(() => of(choices({ bills: [bill('1', 9_000)], weOweINR: 9_000 })));
		await open(c, business());
		c.note.set('Agreed on call');
		// They owe 7,000 and kept 140 back as TDS: 6,860 is the most to set off, and settles all 7,000.
		c.setTheirTds('140');
		expect([c.limit(), c.amount(), c.afterUs(), c.afterThem()]).toEqual([6_860, '6860', 0, 2_140]);
		expect([amounts(c, 'orders'), amounts(c, 'bills')]).toEqual([['3000', '4000'], ['6860']]);
		await vi.waitFor(() => {
			TestBed.tick();
			expect(c.theirTdsUnder.saved()).not.toBeNull();
		});
		c.theirTdsUnder.pick('contractor_other_payment');
		await c.save();
		expect(gateway.recordSetOff.mock.calls[0]?.[1]).toMatchObject({
			amountINR: 6_860,
			tds: null,
			tdsDeducted: { amountINR: 140, section: '393', key: 'contractor_other_payment' },
		});
		// A typed amount that still fits stays; both sides' TDS settle beside it.
		c.setAmount('1000');
		c.setTheirTds('20');
		c.pickTds({ key: 'x', baseINR: 1_000, amountINR: 10 } as never);
		expect([c.amount(), amounts(c, 'orders'), amounts(c, 'bills')]).toEqual(['1000', ['1020', ''], ['1010']]);
		c.setShare('orders', 0, '1000');
		expect(c.splitProblem()).toBe('biz_setoff_split_orders_tds(₹1,000|₹1,020)');
		c.setShare('orders', 0, '1020');
		expect(c.canSave()).toBe(true);
		c.setTheirTds('20.');
		expect([c.theirTdsValue(), c.canSave()]).toEqual([0, false]);
		c.setTheirTds('');
		c.setShare('orders', 0, '1000');
		expect(c.canSave()).toBe(true);
		await c.save();
		expect(gateway.recordSetOff.mock.calls[1]?.[1]).toMatchObject({ amountINR: 1_000, tdsDeducted: null });
	});
});
