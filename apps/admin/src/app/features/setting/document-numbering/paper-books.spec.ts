import type { TemplateRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient, provideTanStackQuery } from '@tanstack/angular-query-experimental';
import { Subject, of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { refusedStep, said } from '@core/accounts/refused-screen.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';
import { PaperBooksGateway } from '@core/orders/paper-books.gateway';
import { NotificationService } from '@data-access/services/notification.service';

import { PaperBooks } from './paper-books';

import type { PaperBookRow, PaperBooksView } from '@saha-textile/contracts';

/** The paper invoice books under the number series (date rules, version 2, pictures 1 and 2), as they are drawn. */

const WORDS = { en: shippedWords('en', /./), bn: shippedWords('bn', /./) };
const MAIN = '19DBYPS6736R1ZZ';
const OTHER = '27DBYPS6736R1ZY';
const book = (over: Partial<PaperBookRow> = {}): PaperBookRow => ({
	id: 'pb_hb',
	locationId: 'loc_mad',
	locationName: 'Madhyamgram',
	gstin: MAIN,
	prefix: 'HB/',
	first: '0001',
	last: '0100',
	firstNumber: 'HB/0001',
	lastNumber: 'HB/0100',
	started: true,
	revision: 3,
	used: 41,
	cancelled: 1,
	missing: 1,
	unused: 57,
	...over,
});
const fresh = book({
	id: 'pb_hc',
	prefix: 'HC/',
	firstNumber: 'HC/0001',
	lastNumber: 'HC/0100',
	started: false,
	revision: 0,
	used: 0,
	cancelled: 0,
	missing: 0,
	unused: 100,
});
const viewOf = (over: Partial<PaperBooksView> = {}): PaperBooksView => ({
	books: [book(), fresh],
	shops: [
		{ locationId: 'loc_mad', name: 'Madhyamgram', gstin: MAIN },
		{ locationId: 'loc_bar', name: 'Barasat', gstin: MAIN },
		{ locationId: 'loc_mum', name: 'Mumbai', gstin: OTHER },
	],
	canEdit: true,
	...over,
});

async function open(view: PaperBooksView | null = viewOf(), lang: 'en' | 'bn' = 'en') {
	const list = vi.fn(() => (view ? of(view) : throwError(() => new Error('down'))));
	const save = vi.fn((_id: string | null, _write: unknown) => of(book()) as never);
	const notifier = { showSuccess: vi.fn(), showError: vi.fn() };
	const popup = { close: vi.fn() };
	const templates: TemplateRef<unknown>[] = [];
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
			provideTanStackQuery(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
			{ provide: PaperBooksGateway, useValue: { list, save } },
			{ provide: NotificationService, useValue: notifier },
			{
				provide: NgbModal,
				useValue: { open: (template: TemplateRef<unknown>) => (templates.push(template), popup) },
			},
		],
	});
	const fixture = TestBed.createComponent(PaperBooks);
	const settle = async () => {
		for (let i = 0; i < 4; i += 1) {
			fixture.detectChanges();
			await new Promise((done) => setTimeout(done, 5));
		}
	};
	await settle();
	const el = fixture.nativeElement as HTMLElement;
	/** The pop-up as the page draws it: its own template, in the state the class is in. */
	const modal = async () => {
		const closed = vi.fn();
		const drawn = templates.at(-1)?.createEmbeddedView({ $implicit: { dismiss: closed } });
		if (!drawn) throw new Error('no pop-up was opened');
		drawn.detectChanges();
		await new Promise((done) => setTimeout(done, 5));
		drawn.detectChanges();
		const root = document.createElement('div');
		root.append(...(drawn.rootNodes as Node[]));
		const redraw = () => drawn.detectChanges();
		return { root, closed, redraw, text: () => text(root) };
	};
	return { c: fixture.componentInstance, el, list, save, notifier, popup, settle, modal };
}
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const type = (root: Element, id: string, value: string) => {
	const input = root.querySelector<HTMLInputElement>(`#${id}`)!;
	input.value = value;
	input.dispatchEvent(new Event('input'));
};

describe('the list of paper books', () => {
	it('shows each book with its shop, its GSTIN and what became of its leaves', async () => {
		const { el } = await open();
		expect([...el.querySelectorAll('thead th')].map(text)).toEqual([
			'Leaves',
			'Shop',
			'Used',
			'Cancelled',
			'Missing',
			'Not used yet',
			'',
		]);
		expect([...el.querySelectorAll('tbody tr')].map((row) => [...row.children].map(text))).toEqual([
			['HB/0001 to HB/0100', `Madhyamgram GSTIN ${MAIN}`, '41', '1', '1', '57', ''],
			['HC/0001 to HC/0100', `Madhyamgram GSTIN ${MAIN}`, '0', '0', '0', '100', ''],
		]);
		// The missing count stands out; a book with none shows a plain 0. The phone's cards say the same.
		expect([...el.querySelectorAll('.status-pending')].map(text)).toEqual(['1', '1']);
		const cells = [...el.querySelectorAll('.d-lg-none .col-6')].map((cell) =>
			text(cell).replace(/(\D)(\d+)$/, '$1 $2'),
		);
		expect(cells.map((cell) => cell.replace(/\s+/g, ' ')).slice(0, 4)).toEqual([
			'Used 41',
			'Cancelled 1',
			'Missing 1',
			'Not used yet 57',
		]);
		const eye = el.querySelector<HTMLAnchorElement>('tbody a');
		expect([eye?.getAttribute('href'), eye?.title]).toEqual([
			'/setting/document-numbering/paper-book/pb_hb',
			'See the leaves',
		]);
	});

	it('is read only without the Administrator role, and shows no table before the first book', async () => {
		const reader = await open(viewOf({ canEdit: false, shops: [] }));
		expect(reader.el.querySelector('#pbk_add')).toBeNull();
		expect(reader.el.querySelectorAll('.ri-pencil-line')).toHaveLength(0);
		expect(reader.el.querySelectorAll('.ri-eye-line')).toHaveLength(4);
		const none = await open(viewOf({ books: [] }));
		expect(none.el.querySelector('table')).toBeNull();
		expect(none.el.querySelector('#pbk_add')).not.toBeNull();
	});

	it('says when it could not be read, with a way to try again', async () => {
		const { el, list, settle } = await open(null, 'bn');
		expect(text(el.querySelector('.alert'))).toContain(said('bn', 'pbk_read_failed'));
		el.querySelector<HTMLButtonElement>('.alert button')?.click();
		await settle();
		expect(list).toHaveBeenCalledTimes(2);
	});
});

describe('setting a book up', () => {
	it('starts on the first shop, shows the numbers as they will be printed, and sends them as typed', async () => {
		const { c, el, save, notifier, popup, modal, list } = await open();
		el.querySelector<HTMLButtonElement>('#pbk_add')?.click();
		const { root, redraw, text: said } = await modal();
		expect(said()).toContain('Add a paper book');
		expect(said()).toContain(`GSTIN ${MAIN}`);
		expect(said()).not.toContain('Numbers in this book');
		const button = root.querySelector<HTMLButtonElement>('#pbk_save')!;
		expect(button.disabled).toBe(true);
		c.pickShop({ value: 'loc_mum' });
		type(root, 'pbk_prefix', ' hd/ ');
		type(root, 'pbk_first', '0001');
		type(root, 'pbk_last', '0100');
		redraw();
		expect(said()).toContain('Numbers in this book HD/0001 to HD/0100');
		expect(said()).toContain(`GSTIN ${OTHER}`);
		button.click();
		await vi.waitFor(() => expect(popup.close).toHaveBeenCalled());
		expect(save.mock.calls).toEqual([
			[null, { locationId: 'loc_mum', prefix: ' hd/ ', first: '0001', last: '0100', revision: null }],
		]);
		expect(notifier.showSuccess).toHaveBeenCalledWith('Paper book saved.');
		await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
	});

	it('changes a new book in full, and only the shop of one with a leaf entered', async () => {
		const { c, el, save, modal } = await open();
		const pencils = el.querySelectorAll<HTMLElement>('tbody [title="Edit"]');
		pencils[1]?.click();
		const free = await modal();
		expect(free.text()).toContain('Edit paper book');
		expect([...free.root.querySelectorAll('input')].filter((box) => box.disabled)).toHaveLength(0);
		expect(c.shopData().map((shop) => shop.value)).toEqual(['loc_mad', 'loc_bar', 'loc_mum']);
		pencils[0]?.click();
		const { root } = await modal();
		for (const id of ['pbk_prefix', 'pbk_first', 'pbk_last'])
			expect(root.querySelector<HTMLInputElement>(`#${id}`)?.disabled).toBe(true);
		// The paper has the GSTIN printed on it: only a shop with the same one can take the book over.
		expect(c.shopData().map((shop) => shop.label)).toEqual(['Madhyamgram', 'Barasat']);
		c.pickShop({ value: 'loc_bar' });
		await c.save();
		expect(save).toHaveBeenCalledWith('pb_hb', {
			locationId: 'loc_bar',
			prefix: 'HB/',
			first: '0001',
			last: '0100',
			revision: 3,
		});
	});

	it('says in words why the server refused it, stays open, and reads the books again', async () => {
		for (const lang of ['en', 'bn'] as const) {
			const { c, el, save, notifier, popup, list } = await open(viewOf(), lang);
			save.mockReturnValueOnce(throwError(() => refusedStep('prefix_used', { prefix: 'HB/' })) as never);
			el.querySelector<HTMLButtonElement>('#pbk_add')?.click();
			await c.save();
			expect(notifier.showError).toHaveBeenCalledWith(said(lang, 'pbk_problem_prefix_used', { prefix: 'HB/' }));
			expect(popup.close).not.toHaveBeenCalled();
			expect(list).toHaveBeenCalledTimes(2);
		}
	});

	it('sends a double press once, and nothing for a company without a shop to choose', async () => {
		const { c, el, save, modal } = await open(viewOf({ shops: [] }));
		el.querySelector<HTMLButtonElement>('#pbk_add')?.click();
		type((await modal()).root, 'pbk_prefix', 'HD/');
		expect([c.locationId(), c.gstin(), c.numbers()]).toEqual(['', null, null]);
		c.pickShop({ value: undefined as never });
		expect(c.locationId()).toBe('');
		const slow = new Subject<unknown>();
		save.mockReturnValueOnce(slow as never);
		const first = c.save();
		await c.save();
		slow.next(book());
		slow.complete();
		await first;
		expect(save).toHaveBeenCalledTimes(1);
	});

	it('closes without saving on Cancel and on the cross', async () => {
		const { el, save, modal } = await open();
		el.querySelector<HTMLButtonElement>('#pbk_add')?.click();
		const { root, closed } = await modal();
		root.querySelector<HTMLButtonElement>('.btn-close')?.click();
		root.querySelector<HTMLButtonElement>('.modal-footer .btn-outline')?.click();
		expect(closed).toHaveBeenCalledTimes(2);
		expect(save).not.toHaveBeenCalled();
	});

	it('opens before the books are read on empty boxes', async () => {
		const { c } = await open(null);
		c.open({} as never, null);
		expect([c.locationId(), c.shopData(), c.numbers()]).toEqual(['', [], null]);
	});
});
