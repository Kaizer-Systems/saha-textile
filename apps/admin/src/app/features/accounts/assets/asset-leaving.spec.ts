import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AssetsGateway } from '@core/accounts/assets.gateway';
import { LedgerGateway } from '@core/accounts/ledger.gateway';
import { ExpenseBillsGateway } from '@core/purchasing/expense-bills.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { AssetLeaving, costLedgers } from './asset-leaving';

const h = vi.hoisted(() => ({ confirm: true as boolean, asked: vi.fn(), undo: { ask: null as unknown, done: true } }));
vi.mock('@features/purchasing/shared/popups', async (original) => ({
	...(await original<typeof import('@features/purchasing/shared/popups')>()),
	askConfirm: async (_modals: unknown, ask: unknown) => {
		h.asked(ask);
		return h.confirm;
	},
}));
vi.mock('../document-undo', async (original) => ({
	...(await original<typeof import('../document-undo')>()),
	askUndo: async (_modals: unknown, _transloco: unknown, ask: { act: (reason: string) => Promise<unknown> }) => {
		h.undo.ask = ask;
		if (h.undo.done) await ask.act('typed twice');
		return h.undo.done;
	},
}));

/** An asset leaving the register: sold, scrapped or given away, its undo, its credit note, and one entered by mistake. */

const ledger = (id: string, name: string, over: object = {}) => ({
	id,
	name,
	active: true,
	nature: 'expense',
	handPosting: true,
	systemKey: null,
	roles: [],
	groupId: 'g_exp',
	...over,
});
const CHART = {
	groups: [
		{ id: 'g_bank', systemKey: 'bank_accounts', parentId: null },
		{ id: 'g_exp', systemKey: null, parentId: null },
	],
	ledgers: [
		ledger('repairs', 'Repairs'),
		ledger('fees', 'Audit fees'),
		ledger('closed', 'Closed', { active: false }),
		ledger('cogs', 'Cost of goods', { handPosting: false }),
		ledger('prepaid', 'Prepaid expenses', { nature: 'asset', systemKey: 'prepaid_expenses' }),
		ledger('prepaid2', 'Prepaid rent', { nature: 'asset', roles: ['prepaid_expenses'] }),
		ledger('bank', 'Test bank', { nature: 'asset', groupId: 'g_bank' }),
	],
};
const asset = (over: object = {}) => ({
	id: 'as_1',
	tag: 'FA-1',
	version: 4,
	status: 'active',
	costINR: 12_000,
	disposal: null,
	disposedOn: null,
	disposalINR: null,
	...over,
});
const down = () => throwError(() => new Error('down')) as never;
const shut = () =>
	throwError(() => ({
		error: {
			error: {
				issues: [{ code: 'voucher_problem:period_locked', message: 'x', params: { bookOn: '2026-12-01' } }],
			},
		},
	})) as never;

/** The day in every date box. */
const DAY = '2026-11-20';

async function open(value: object = asset(), options: { read?: boolean; chart?: object } = {}) {
	const read = options.read ?? true;
	const chart = options.chart ?? CHART;
	const step = () => vi.fn((..._args: unknown[]) => of({}) as never);
	const gateway = {
		disposalFigures: vi.fn((..._args: unknown[]) => of({ receivedPaise: 100 }) as never),
		dispose: step(),
		disposalJournalled: step(),
		undoDisposal: step(),
		saleCreditNote: step(),
		correct: step(),
	};
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: AssetsGateway, useValue: gateway },
			{ provide: LedgerGateway, useValue: { chart: () => (read ? of(chart) : down()) } },
			{ provide: ExpenseBillsGateway, useValue: { gstRates: () => (read ? of({ rates: [0, 5, 12] }) : down()) } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: {} },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params?: Record<string, unknown>) =>
						params && Object.keys(params).length ? `${key}(${Object.values(params).join('|')})` : key,
					selectTranslation: () => of({}),
				},
			},
		],
	});
	TestBed.overrideComponent(AssetLeaving, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(AssetLeaving);
	fixture.componentRef.setInput('asset', value);
	// The page is made without its template, so the days its three date boxes would fill in are given here.
	for (const day of ['on', 'noteOn', 'mistakeOn'] as const) fixture.componentInstance[day].set(DAY);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
		fixture.detectChanges();
	};
	await settle();
	return { c: fixture.componentInstance, gateway, notifier, settle };
}

beforeEach(() => {
	h.confirm = true;
	h.undo.done = true;
	h.asked.mockClear();
});

describe('what the page offers', () => {
	it('never offers another location’s cash box for the price, and says so when nothing else is left (R4-18)', async () => {
		const CASH = { id: 'g_cash', systemKey: 'cash_in_hand', parentId: null };
		const tills = {
			groups: [...CHART.groups, CASH],
			ledgers: [
				ledger('bar', 'Baranagar till', { nature: 'asset', groupId: 'g_cash' }),
				ledger('gar', 'Gariahat till', { nature: 'asset', groupId: 'g_cash' }),
			],
		};
		const offered = async (othersCashBoxes: string[]) => {
			const { c } = await open(asset(), { chart: { ...tills, othersCashBoxes } });
			return [c.moneyLedgers().map((one) => one.value), c.noBoxHere()];
		};
		expect(await offered(['gar'])).toEqual([['bar'], false]);
		expect(await offered(['bar', 'gar'])).toEqual([[], true]);
		expect((await open()).c.noBoxHere()).toBe(false);
	});

	it('is the accounts money comes into, the rates of the day, and the expenses a mistake can move to', async () => {
		const { c } = await open();
		expect(c.moneyLedgers()).toEqual([{ value: 'bank', label: 'Test bank' }]);
		expect(c.costLedgers().map((one) => one.value)).toEqual(['fees', 'prepaid', 'prepaid2', 'repairs']);
		expect(costLedgers(undefined)).toEqual([]);
		expect(c.rateOptions().map((option) => option.label)).toEqual(['assets_no_gst', '5%', '12%']);
		expect([c.canLeave(), c.unposted(), c.day('2026-11-20')]).toEqual([true, false, c.day('2026-11-20')]);
		expect((await open(asset(), { read: false })).c.rateOptions()).toHaveLength(1);
	});

	it('takes the day and the money of one marked disposed before, and none of one already posted', async () => {
		const before = await open(asset({ status: 'disposed', disposedOn: '2026-05-01', disposalINR: 900 }));
		expect([before.c.unposted(), before.c.on(), before.c.price()]).toEqual([true, '2026-05-01', 900]);
		const free = await open(asset({ status: 'disposed', disposedOn: '2026-05-01' }));
		expect(free.c.price()).toBe(0);
		const figures = { receivedPaise: 500 };
		const posted = await open(asset({ status: 'disposed', disposal: { figures }, disposedOn: '2026-05-01' }));
		expect([posted.c.canLeave(), posted.c.figures(), posted.c.on() === '2026-05-01']).toEqual([
			false,
			figures,
			false,
		]);
	});
});

describe('a disposal as it is typed', () => {
	it('is scrapped with no money, or sold into an account, and waits for the box it still needs', async () => {
		const { c, gateway, settle } = await open();
		expect(c.write()).toEqual({
			on: DAY,
			proceedsINR: 0,
			receivedInLedgerId: null,
			sale: null,
			extraGst: null,
			version: 4,
		});
		await settle();
		expect([gateway.disposalFigures.mock.calls.length, c.figures()]).toEqual([1, { receivedPaise: 100 }]);
		c.price.set(900);
		expect([c.write(), c.figures()]).toEqual([null, null]);
		c.pick('receivedIn', { value: 'bank' } as never);
		expect(c.write()).toMatchObject({ proceedsINR: 900, receivedInLedgerId: 'bank', sale: null });
		c.on.set('');
		expect(c.write()).toBeNull();
		await c.dispose();
		expect(gateway.dispose).not.toHaveBeenCalled();
	});

	it('with GST needs its invoice, buyer, State and HSN, and keeps GST charged beside the rate', async () => {
		const { c } = await open();
		c.price.set(900);
		c.pick('receivedIn', { value: 'bank' } as never);
		c.pick('gstRate', { value: '5' } as never);
		const ready = () => c.write() !== null;
		expect(ready()).toBe(false);
		c.invoiceNumber.set(' FA/1 ');
		expect(ready()).toBe(false);
		c.buyerName.set(' Test Buyer ');
		expect(ready()).toBe(false);
		c.pick('stateCode', { value: String(c.stateOptions[0]?.value) } as never);
		expect(ready()).toBe(false);
		c.hsn.set('847');
		expect(ready()).toBe(false);
		c.hsn.set('8471');
		expect(c.write()?.sale).toEqual({
			invoiceNumber: 'FA/1',
			buyerName: 'Test Buyer',
			buyerGstin: null,
			stateCode: c.stateOptions[0]?.value,
			hsn: '8471',
			gstRatePct: 5,
		});
		c.buyerGstin.set(' test-gstin ');
		c.extraIgst.set(3);
		expect(c.write()).toMatchObject({
			sale: { buyerGstin: 'TEST-GSTIN' },
			extraGst: { cgstINR: 0, sgstINR: 0, igstINR: 3 },
		});
		c.pick('gstRate', { value: undefined } as never);
		expect(c.write()).toMatchObject({ sale: null, extraGst: null });
	});
});

describe('posting it', () => {
	it('sends it, on the first open day when its own month is shut, and says why when it is refused', async () => {
		const { c, gateway, notifier } = await open();
		await c.dispose();
		expect(gateway.dispose).toHaveBeenLastCalledWith('as_1', expect.objectContaining({ bookOn: null, version: 4 }));
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_disposed');
		gateway.dispose.mockReturnValueOnce(shut());
		await c.dispose();
		expect(gateway.dispose).toHaveBeenLastCalledWith('as_1', expect.objectContaining({ bookOn: '2026-12-01' }));
		h.confirm = false;
		gateway.dispose.mockReturnValueOnce(shut());
		await c.dispose();
		expect(notifier.showError).toHaveBeenLastCalledWith('book_on_declined_period_locked');
		gateway.dispose.mockReturnValueOnce(down());
		await c.dispose();
		expect([notifier.showError.mock.calls.length, c.busy()]).toEqual([2, false]);
	});

	it('takes a journal already written by hand as its posting', async () => {
		const { c, gateway } = await open(asset({ status: 'disposed' }));
		c.voucherNumber.set(' JV/1 ');
		await c.journalled();
		expect(gateway.disposalJournalled).toHaveBeenCalledWith('as_1', { voucherNumber: 'JV/1', version: 4 });
	});
});

describe('taking it back', () => {
	const asked = () => h.undo.ask as { body: string; help?: string; params: object };

	it('says what the undo turns round: a sale, a posted disposal, or a journal of one’s own', async () => {
		const sold = await open(
			asset({ status: 'disposed', disposal: { sale: {}, voucherId: 'v1', journalNumber: 'JV/2' } }),
		);
		await sold.c.undo();
		expect(asked()).toMatchObject({
			body: 'assets_undo_body_sale',
			help: 'assets_undo_help_sale',
			params: { tag: 'FA-1', number: 'JV/2' },
		});
		expect(sold.gateway.undoDisposal).toHaveBeenCalledWith('as_1', { reason: 'typed twice', version: 4 });
		expect(sold.notifier.showSuccess).toHaveBeenCalledWith('assets_undone');
		await (await open(asset({ status: 'disposed', disposal: { sale: null, voucherId: 'v1' } }))).c.undo();
		expect(asked()).toMatchObject({ body: 'assets_undo_body', params: { number: '' } });
		expect(asked().help).toBeUndefined();
		h.undo.done = false;
		const own = await open(asset({ status: 'disposed', disposal: { sale: null, voucherId: null } }));
		await own.c.undo();
		expect(asked().body).toBe('assets_undo_body_journal');
		expect(own.notifier.showSuccess).not.toHaveBeenCalled();
		await (await open()).c.undo();
		expect(asked()).toMatchObject({ body: 'assets_undo_body_journal', params: { number: '' } });
	});

	it('of a sale by a credit note is asked first, with the money going back', async () => {
		const figures = { receivedPaise: 90_000 };
		const { c, gateway, notifier } = await open(asset({ status: 'disposed', disposal: { sale: {}, figures } }));
		c.noteNumber.set(' CN/1 ');
		c.noteWhy.set(' came back ');
		h.confirm = false;
		await c.creditNote();
		expect(h.asked).toHaveBeenCalledWith(
			expect.objectContaining({ params: { tag: 'FA-1', number: 'CN/1', amount: '₹900.00' } }),
		);
		expect(gateway.saleCreditNote).not.toHaveBeenCalled();
		h.confirm = true;
		await c.creditNote();
		expect(gateway.saleCreditNote).toHaveBeenCalledWith('as_1', {
			number: 'CN/1',
			on: DAY,
			reason: 'came back',
			version: 4,
			bookOn: null,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_note_done');
		h.confirm = false;
		await (await open()).c.creditNote();
		expect(h.asked).toHaveBeenLastCalledWith(
			expect.objectContaining({ params: expect.objectContaining({ amount: '₹0.00' }) }),
		);
	});

	it('of one that was never an asset moves its cost to the expense chosen', async () => {
		const { c, gateway, notifier } = await open();
		await c.correct();
		expect(h.asked).not.toHaveBeenCalled();
		c.pick('mistakeLedger', { value: 'repairs' } as never);
		c.mistakeWhy.set(' a repair ');
		h.confirm = false;
		await c.correct();
		expect(h.asked).toHaveBeenCalledWith(
			expect.objectContaining({ params: { tag: 'FA-1', amount: '₹12,000.00', ledger: 'Repairs' } }),
		);
		expect(gateway.correct).not.toHaveBeenCalled();
		h.confirm = true;
		await c.correct();
		expect(gateway.correct).toHaveBeenCalledWith('as_1', {
			on: DAY,
			ledgerId: 'repairs',
			reason: 'a repair',
			version: 4,
			bookOn: null,
		});
		expect(notifier.showSuccess).toHaveBeenCalledWith('assets_mistake_done');
	});
});
