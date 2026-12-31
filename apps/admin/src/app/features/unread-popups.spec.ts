// The calendar's own words are marked for $localize, which the app loads in main.ts.
import '@angular/localize/init';

import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AdminLanguagesGateway } from '@core/admin-languages/admin-languages.gateway';
import { HttpAdminLanguagesGateway } from '@core/admin-languages/http-admin-languages.gateway';
import { ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

import { OrderSetPopup } from './order/create-order/order-set-popup';
import { PbHistory } from './page-builder/builder/pb-history';
import { LanguagesSettings } from './setting/languages/languages';

/** A popup whose reading failed says so in place of its waiting, and reads again when asked. */
let shop: ShopAnswers;
beforeEach(() => {
	vi.useFakeTimers();
	shop = new ShopAnswers();
});
afterEach(() => {
	document.querySelectorAll('ngb-modal-window, ngb-modal-backdrop').forEach((one) => one.remove());
	vi.useRealTimers();
});
const words = (el: Element | null) => el?.textContent?.replace(/\s+/g, ' ').trim();
const said = (el: ParentNode) => words(el.querySelector('.alert'));
const again = (el: ParentNode) => el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
const popup = [{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } }];
const FAILED = 'something_went_wrong_please_try_again try_again';

const SET = 'catalog/products/set1/bundle/builder';
const piece = {
	key: 'saree',
	title: 'Saree',
	quantity: 1,
	priceInSetINR: 16_400,
	todayINR: 16_400,
	saleINR: null,
	soldBy: 'piece',
	inStock: true,
	variants: [],
};
const set = {
	levels: [{ code: 'a', label: 'Drape', take: 1, priceMode: 'difference', items: [piece] }],
	extras: [],
	pricing: {
		base: { kind: 'pieces' },
		inputs: [],
		methodRules: [],
		methodCombine: 'all',
		params: {},
		rules: [],
		combine: 'all',
		capAtSeparately: false,
		roundTo: 'one',
	},
};

it('a set that could not be read for an order is asked for again', async () => {
	shop.refuses.set(SET, 500);
	const { page, el, settle } = await openForm(shop, OrderSetPopup, { providers: popup });
	void page.start('set1', 'Wedding set');
	await settle();
	expect([said(el), el.textContent?.includes('loading')]).toEqual([FAILED, false]);
	shop.refuses.delete(SET);
	shop.answers.set(SET, { page: set });
	shop.late.set(SET, 5000);
	again(el);
	await settle();
	expect([said(el), el.textContent?.includes('loading')]).toEqual([undefined, true]);
	await settle(5000);
	expect(el.textContent).toContain('Drape');
	expect(page.ready()).toBe(true);
});

it.each([
	['nobody has', () => shop.refuses.set(SET, 404)],
	['has nothing left in it', () => shop.answers.set(SET, { page: null })],
])('a set that %s is said to be gone', async (_why, arrange) => {
	arrange();
	const { page, el, settle } = await openForm(shop, OrderSetPopup, { providers: popup });
	void page.start('set1', 'Wedding set');
	await settle();
	expect([said(el), el.textContent?.includes('loading')]).toEqual(['ord_problem_product_missing', false]);
	expect(page.ready()).toBe(false);
});

const HISTORY = 'page-builder/layouts/lay_winter/history';
const history = {
	layoutId: 'lay_winter',
	pageType: 'home',
	locale: 'en',
	name: 'Winter',
	session: [],
	readOnly: false,
};

it('the saved versions of a page that could not be read are asked for again', async () => {
	shop.refuses.set(HISTORY, 500);
	const { page, el, settle } = await openForm(shop, PbHistory, { providers: popup });
	page.start(history);
	await settle();
	expect([said(el), el.querySelector('#pb_history_saved')]).toEqual([FAILED, null]);
	shop.refuses.delete(HISTORY);
	shop.answers.set(HISTORY, { revisions: [] });
	again(el);
	await settle();
	expect([said(el), words(el.querySelector('#pb_history_saved'))]).toEqual([undefined, 'pb_history_none']);
});

it('the history of a layout that is gone says so', async () => {
	shop.refuses.set(HISTORY, 404);
	const { page, el, settle } = await openForm(shop, PbHistory, { providers: popup });
	page.start(history);
	await settle();
	expect([said(el), el.querySelector('#pb_history_saved')]).toEqual(['pb_refused_layout_not_found', null]);
});

const TODO = 'languages/hi/todo';
const hindi = {
	code: 'hi',
	admin: true,
	shop: 'draft',
	everOn: false,
	todo: 3,
	itemsWithText: 10,
	addresses: 0,
} as never;
const left = { lines: [{ area: 'products', count: 3, blocksShop: true }] };
const languages = async () => {
	const form = await openForm(shop, LanguagesSettings, {
		providers: [{ provide: AdminLanguagesGateway, useClass: HttpAdminLanguagesGateway }],
	});
	return { ...form, dialog: () => document.querySelector('ngb-modal-window') as Element };
};

it('what is left to write in a language is asked for again, and is never called not saved', async () => {
	shop.refuses.set(TODO, 500);
	const { page, dialog, settle } = await languages();
	page.openTodo(hindi);
	await settle();
	expect([said(dialog()), words(dialog())?.includes('please_wait')]).toEqual([FAILED, false]);
	expect(words(dialog())).not.toContain('not_saved');
	shop.refuses.delete(TODO);
	shop.answers.set(TODO, left);
	again(dialog());
	await settle();
	expect([said(dialog()), words(dialog())?.includes('lang_area_products')]).toEqual([undefined, true]);
});

it('a language that is not on sale yet says it too when what is left could not be read', async () => {
	shop.refuses.set(TODO, 404);
	const { page, dialog, settle } = await languages();
	page.onShopToggle(hindi, { target: Object.assign(document.createElement('input'), { checked: true }) } as never);
	await settle();
	expect(words(dialog().querySelector('app-read-failed'))).toBe('lang_error_unknown_language try_again');
	page.confirm();
	await settle();
	expect(words(dialog().querySelector('app-read-failed'))).toBe('lang_error_unknown_language try_again');
	expect(words(dialog())).not.toContain('please_wait');
});

it('a reading that fails after another popup was opened says nothing there', async () => {
	shop.refuses.set(TODO, 500);
	const { page, dialog, settle } = await languages();
	page.openTodo(hindi);
	page.openAdd();
	await settle();
	expect([dialog().querySelector('app-read-failed'), page.todoFailed()]).toEqual([null, null]);
});
