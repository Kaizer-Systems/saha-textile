import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { BehaviorSubject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedStep, said } from '@core/accounts/refused-screen.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { PaperBooksGateway } from '@core/orders/paper-books.gateway';
import { AuthStore } from '@core/state/auth.store';
import { WORKLIST_KEYS } from '@core/worklist/worklist.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { PaperBookLeaves } from './paper-book-leaves';

import type { ReasonAsk } from '@features/purchasing/shared/reason-popup';
import type { PaperLeafRow, PaperLeavesQuery, PaperLeavesView } from '@saha-textile/contracts';

/** One paper book's leaves (date rules, version 2, picture 5), with the example of the report on 14 December 2026. */

const WORDS = { en: shippedWords('en', /./), bn: shippedWords('bn', /./) };
const used = (over: object = {}): PaperLeafRow =>
	({
		state: 'used',
		leaf: 41,
		number: 'HB/0041',
		orderId: 'ord_41',
		orderNumber: 'ST-2612-100041',
		day: '2026-11-28',
		buyer: null,
		amountINR: 5250,
		booksOn: '2026-12-01',
		returnMonth: '2026-12',
		reportedLater: true,
		...over,
	}) as PaperLeafRow;
const LEAVES: PaperLeafRow[] = [
	used({
		leaf: 43,
		number: 'HB/0043',
		day: '2026-12-06',
		buyer: 'Rina Dutta',
		amountINR: 2625,
		booksOn: '2026-12-06',
		reportedLater: false,
	}),
	{ state: 'missing', leaf: 42, number: 'HB/0042', later: { number: 'HB/0043', state: 'used' } },
	used(),
	{
		state: 'cancelled',
		leaf: 39,
		number: 'HB/0039',
		reason: 'Spoilt: wrong amount written. ',
		byName: 'Sohini Pal',
		// 00:30 on 12 November in India.
		at: '2026-11-11T19:00:00.000Z',
	},
	{ state: 'cancelled', leaf: 38, number: 'HB/0038', reason: 'Torn', byName: null, at: '2026-11-11T19:00:00.000Z' },
	{ state: 'missing', leaf: 37, number: 'HB/0037', later: { number: 'HB/0038', state: 'cancelled' } },
];
const viewOf = (over: Partial<PaperLeavesView> = {}): PaperLeavesView =>
	({
		book: { id: 'pb_hb', firstNumber: 'HB/0001', lastNumber: 'HB/0100', locationName: 'Madhyamgram' },
		tabs: { all: 43, missing: 2, cancelled: 2, later: 1 },
		tab: 'all',
		page: 1,
		pageSize: 20,
		total: 43,
		leaves: LEAVES,
		rest: { count: 57, first: 'HB/0044', last: 'HB/0100' },
		canAct: true,
		...over,
	}) as PaperLeavesView;

interface Options {
	view?: PaperLeavesView | null;
	lang?: 'en' | 'bn';
	permissions?: string[];
	/** What the person writes in the reason pop-up; null closes it. */
	reason?: string | null;
	/** The tab the address names. */
	tab?: string;
}

async function open({
	view = viewOf(),
	lang = 'en',
	permissions = ['setting.index'],
	reason = 'Torn leaf',
	tab,
}: Options = {}) {
	const leaves = vi.fn((_id: string, _query: PaperLeavesQuery) =>
		view ? of(view) : throwError(() => new Error('down')),
	);
	const cancel = vi.fn((_id: string, _leaf: number, _write: unknown) => of(undefined) as never);
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const asked: ReasonAsk[] = [];
	const refused: unknown[] = [];
	const modals = {
		open: () => {
			let settle: { yes: (value: unknown) => void; no: (error: unknown) => void };
			const result = new Promise((yes, no) => (settle = { yes, no }));
			const start = (ask: ReasonAsk) => {
				asked.push(ask);
				if (reason === null) return settle.no(new Error('closed'));
				// As the pop-up does: a refusal is shown in it, and here the person then closes it.
				ask.act(reason).then(
					(value) => settle.yes(value ?? true),
					(error: unknown) => (refused.push(error), settle.no(new Error('closed'))),
				);
			};
			return { componentInstance: { start }, result };
		},
	};
	const params = new BehaviorSubject(convertToParamMap({ id: 'pb_hb' }));
	const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const again = vi.spyOn(queries, 'invalidateQueries');
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [
			TranslocoTestingModule.forRoot({
				langs: WORDS,
				translocoConfig: { availableLangs: ['en', 'bn'], defaultLang: lang },
				preloadLangs: true,
			}),
		],
		providers: [
			provideRouter([]),
			provideTanStackQuery(queries),
			{ provide: PaperBooksGateway, useValue: { leaves, cancel } },
			{ provide: NotificationService, useValue: notifier },
			{ provide: NgbModal, useValue: modals },
			{ provide: AuthStore, useValue: { permissions: () => permissions } },
			{
				provide: ActivatedRoute,
				useValue: { paramMap: params, snapshot: { queryParamMap: convertToParamMap(tab ? { tab } : {}) } },
			},
		],
	});
	const fixture = TestBed.createComponent(PaperBookLeaves);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	fixture.detectChanges();
	const el = fixture.nativeElement as HTMLElement;
	const first = text(el);
	await settle();
	return { c: fixture.componentInstance, el, first, leaves, cancel, notifier, asked, refused, params, settle, again };
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const links = (el: Element, words: string) =>
	[...el.querySelectorAll<HTMLAnchorElement>('a')].filter((link) => text(link) === words);

describe('the leaves of a paper book', () => {
	it('shows each leaf with its day, its place in the books and in the GST return, or why it is not there', async () => {
		const { el, first } = await open();
		expect(first).toContain(said('en', 'loading'));
		expect(text(el)).toContain('HB/0001 to HB/0100 · Madhyamgram');
		expect([...el.querySelectorAll('.nav-link')].map(text)).toEqual([
			'All (43)',
			'Missing (2)',
			'Cancelled (2)',
			'Reported later (1)',
		]);
		expect([...el.querySelectorAll('tbody tr')].map((row) => [...row.children].map(text))).toEqual([
			['HB/0043', 'Used', '6 Dec 2026', 'Rina Dutta', '₹2,625', '6 Dec 2026', 'December 2026'],
			[
				'HB/0042',
				'Missing',
				'HB/0043 is already entered. Enter this leaf too, or mark it cancelled. Enter this leaf Mark cancelled',
			],
			[
				'HB/0041',
				'Used',
				'28 Nov 2026',
				'Walk-in customer',
				'₹5,250',
				'1 Dec 2026',
				'December 2026 As a missed invoice of 28 Nov 2026',
			],
			['HB/0039', 'Cancelled', 'Spoilt: wrong amount written. Marked by Sohini Pal, 12 Nov 2026.'],
			['HB/0038', 'Cancelled', 'Torn. Marked on 12 Nov 2026.'],
			[
				'HB/0037',
				'Missing',
				'HB/0038 is already marked cancelled. Enter this leaf too, or mark it cancelled. Enter this leaf Mark cancelled',
			],
		]);
		expect(text(el)).toContain('57 leaves not used yet: HB/0044 to HB/0100.');
		// The phone's cards carry the same leaves.
		const cards = [...el.querySelectorAll('.d-lg-none > div')].map(text);
		expect(cards).toHaveLength(6);
		expect(cards[2]).toContain('Day on the leaf 28 Nov 2026');
		expect(links(el, 'Enter this leaf')[0]?.getAttribute('href')).toBe('/order/create?paperBook=pb_hb&leaf=42');
	});

	it.each(['en', 'bn'] as const)('says so when no GST return could take a leaf any more, in %s', async (lang) => {
		const { el } = await open({ lang, view: viewOf({ leaves: [used({ returnMonth: null })] }) });
		const row = [...el.querySelectorAll('tbody tr')].map((one) => [...one.children].map(text));
		// No month, so nothing to be a missed invoice in.
		expect(row[0]?.at(-1)).toBe(said(lang, 'pbl_no_return'));
	});

	it('offers nothing to do to someone who only reads, and the way back only to who may open it', async () => {
		const { el } = await open({ view: viewOf({ canAct: false }), permissions: ['accounts.index'] });
		expect(links(el, 'Enter this leaf')).toHaveLength(0);
		expect(links(el, 'Mark cancelled')).toHaveLength(0);
		expect(text(el)).toContain('HB/0043 is already entered.');
		expect(links(el, 'Back')).toHaveLength(0);
		const manager = await open();
		expect(links(manager.el, 'Back')[0]?.getAttribute('href')).toBe('/setting/document-numbering');
	});

	it('asks the server for the tab and the page opened, and starts a new tab on its first page', async () => {
		const { c, el, leaves, settle } = await open();
		expect(leaves).toHaveBeenLastCalledWith('pb_hb', { tab: 'all', page: 1, pageSize: 20 });
		const page2 = [...el.querySelectorAll<HTMLElement>('app-pagination a')].find((link) => text(link) === '2');
		page2?.click();
		await settle();
		expect(leaves).toHaveBeenLastCalledWith('pb_hb', { tab: 'all', page: 2, pageSize: 20 });
		el.querySelector<HTMLElement>('#pbl_tab_missing')?.click();
		await settle();
		expect(leaves).toHaveBeenLastCalledWith('pb_hb', { tab: 'missing', page: 1, pageSize: 20 });
		expect(c.page()).toBe(1);
		expect(el.querySelector('#pbl_tab_missing')?.classList.contains('active')).toBe(true);
	});

	it('opens on the tab the address names, as the Worklist does, and on all leaves for a name it does not know', async () => {
		const { el, leaves } = await open({ tab: 'missing' });
		expect(leaves).toHaveBeenLastCalledWith('pb_hb', { tab: 'missing', page: 1, pageSize: 20 });
		expect(el.querySelector('#pbl_tab_missing')?.classList.contains('active')).toBe(true);
		const other = await open({ tab: 'torn' });
		expect(other.leaves).toHaveBeenLastCalledWith('pb_hb', { tab: 'all', page: 1, pageSize: 20 });
	});

	it('names the one leaf left, says nothing about a full book, and shows an empty tab as empty', async () => {
		const one = await open({ view: viewOf({ rest: { count: 1, first: 'HB/0100', last: 'HB/0100' } }) });
		expect(text(one.el)).toContain('1 leaf not used yet: HB/0100.');
		const full = await open({ view: viewOf({ rest: null, total: 0, leaves: [] }) });
		expect(text(full.el)).not.toContain('not used yet');
		expect(text(full.el.querySelector('tbody'))).toBe(said('en', 'no_data_found'));
		expect(full.el.querySelector('app-pagination')).toBeNull();
	});

	it('says when it could not be read, with a way to try again', async () => {
		const { el, leaves, settle } = await open({ view: null, lang: 'bn' });
		expect(text(el)).toContain(said('bn', 'pbl_read_failed'));
		el.querySelector<HTMLButtonElement>('.alert button')?.click();
		await settle();
		expect(leaves).toHaveBeenCalledTimes(2);
	});
});

describe('marking a leaf cancelled', () => {
	it('asks why, sends it for that leaf, says so and reads the leaves and the Worklist again', async () => {
		const { el, asked, cancel, notifier, leaves, settle, again } = await open();
		links(el, 'Mark cancelled')[0]?.click();
		await settle();
		expect(asked[0]).toMatchObject({ title: 'pbl_cancel_title', params: { number: 'HB/0042' }, label: 'reason' });
		expect(cancel).toHaveBeenCalledWith('pb_hb', 42, { reason: 'Torn leaf' });
		expect(notifier.showSuccess).toHaveBeenCalledWith('HB/0042 is marked cancelled.');
		expect(leaves).toHaveBeenCalledTimes(2);
		expect(again).toHaveBeenCalledWith({ queryKey: WORKLIST_KEYS.all });
	});

	it('sends nothing when the pop-up is closed', async () => {
		const { el, cancel, notifier, settle } = await open({ reason: null });
		links(el, 'Mark cancelled')[0]?.click();
		await settle();
		expect(cancel).not.toHaveBeenCalled();
		expect(notifier.showSuccess).not.toHaveBeenCalled();
	});

	it('says which order has the leaf when another counter entered it first, in both languages', async () => {
		for (const lang of ['en', 'bn'] as const) {
			const { c, cancel, refused, notifier, leaves, settle } = await open({ lang });
			const taken = { number: 'HB/0042', order: 'ST-2612-100042' };
			cancel.mockReturnValueOnce(throwError(() => refusedStep('leaf_used', taken)) as never);
			await c.cancel({ leaf: 42, number: 'HB/0042' });
			await settle();
			expect(refused).toEqual([{ error: { message: said(lang, 'pbk_problem_leaf_used', taken) } }]);
			expect(notifier.showSuccess).not.toHaveBeenCalled();
			expect(leaves).toHaveBeenCalledTimes(2);
		}
	});
});
