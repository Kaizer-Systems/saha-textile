import type { Type } from '@angular/core';

import { TRANSLOCO_MISSING_HANDLER } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { type OpenWith, ShopAnswers, openForm } from '@shared/ui/pick-box/saved-picks.testing';

/** Someone who may do everything. */
const EVERYTHING = Object.assign(['everything'], { includes: () => true, some: () => true, every: () => true });
const everyRight = {
	provide: AuthStore,
	useValue: { permissions: () => EVERYTHING, principal: () => null, user: () => null, administrator: () => true },
};
const popup = { provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } };

/** What the date boxes read: today, and no first or last day. */
export const TODAY = {
	'date-rules/bounds': {
		grain: 'day',
		first: null,
		last: null,
		shut: [],
		posts: [],
		asOf: '2026-12-31T06:00:00.000Z', // law-values:allow an example day for specs
		today: '2026-12-31', // law-values:allow an example day for specs
		opensOn: '2026-12-31', // law-values:allow an example day for specs
		horizonMonths: 18,
		staffBackDays: 7,
	},
};

/** What a page needs to be opened: what the API answers, and what a person presses to get to the part meant. */
export interface Opening<T> {
	type: Type<T>;
	with?: OpenWith;
	answers?: Record<string, unknown>;
	open?: (page: T) => void;
}
export interface Opened {
	el: HTMLElement;
	/** What drawing the page has thrown. */
	errors: string[];
	settle: (ms?: number) => Promise<void>;
}
export async function openPage<T>(shop: ShopAnswers, one: Opening<T>): Promise<Opened> {
	for (const [path, answer] of Object.entries(one.answers ?? {}))
		if (!shop.answers.has(path)) shop.answers.set(path, answer);
	const form = await openForm(shop, one.type, {
		id: 'one',
		...one.with,
		providers: [everyRight, popup, ...(one.with?.providers ?? [])],
	});
	if (one.open) {
		one.open(form.page);
		await form.settle();
	}
	// A page that could not be drawn would say nothing at all: that is a fault of the test's answers.
	expect(form.errors).toEqual([]);
	return form;
}

/** A list on a page: where its rows are read from, and what it says when there are none. */
export interface UnreadList {
	name: string;
	read: string;
	none: string;
	/** Its own words for a reading that failed. */
	failed?: string;
	/** The title of the card it stands in, when another list of the page says the same. */
	card?: string;
	/** An answer with no rows, when an empty list isn't one. */
	empty?: unknown;
	openIt: (shop: ShopAnswers) => Promise<Opened>;
}
export const list = <T>(one: Omit<UnreadList, 'openIt'> & Opening<T>): UnreadList => ({
	...one,
	openIt: (shop) => openPage(shop, one),
});

/** A page of one record: where it is read from, and what it says when nobody has the record. */
export interface UnreadRecord {
	name: string;
	read: string;
	gone: string;
	openIt: (shop: ShopAnswers) => Promise<Opened>;
}
export const record = <T>(one: Omit<UnreadRecord, 'openIt'> & Opening<T>): UnreadRecord => ({
	...one,
	openIt: (shop) => openPage(shop, one),
});

const FAILED = 'something_went_wrong_please_try_again';
let shop: ShopAnswers;
function inAShop(): void {
	beforeEach(() => {
		vi.useFakeTimers();
		shop = new ShopAnswers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});
}
const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** "There are none" is said only once the API has said so: not while it is asked, and not when it couldn't be read. */
export function saysNoneOnlyWhenRead(lists: UnreadList[]): void {
	inAShop();
	it.each(lists)(
		'$name: "none" is said only after an answer',
		async ({ read, none, failed, card, empty, openIt }) => {
			shop.refuses.set(read, 500);
			const { el, settle } = await openIt(shop);
			const cards = () => [...el.querySelectorAll('app-page-wrapper')];
			const part = () => (card ? cards().find((one) => words(one).startsWith(card)) : el);
			const said = () => [words(part()?.querySelector('app-read-failed')), words(part()).includes(none)];
			expect(said()).toEqual([`${failed ?? FAILED} try_again`, false]);
			shop.refuses.delete(read);
			shop.late.set(read, 5000);
			if (empty !== undefined) shop.answers.set(read, empty);
			part()?.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
			await settle();
			expect(said()).toEqual(['', false]);
			await settle(6000);
			expect(said()).toEqual(['', true]);
		},
	);
}

/** "Not found" is said only of a record that nobody has; any other failure can be read again. */
export function saysGoneOnlyWhenGone(records: UnreadRecord[]): void {
	inAShop();
	it.each(records)('$name: "not found" is said only when nobody has it', async ({ read, gone, openIt }) => {
		shop.refuses.set(read, 404);
		const missing = await openIt(shop);
		expect([words(missing.el.querySelector('app-read-failed')), words(missing.el).includes(gone)]).toEqual([
			'',
			true,
		]);
		shop.refuses.set(read, 500);
		const { el, settle } = await openIt(shop);
		expect([words(el.querySelector('app-read-failed')), words(el).includes(gone)]).toEqual([
			`${FAILED} try_again`,
			false,
		]);
		shop.late.set(read, 60_000);
		shop.refuses.delete(read);
		el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
		await settle();
		expect([words(el.querySelector('app-read-failed')), words(el).includes(gone)]).toEqual(['', false]);
	});
}

/** What a page works out from a reading: its figures and counts, and the buttons that act on what was read. */
export interface UnreadFigure {
	name: string;
	/** Where it is read from; a reading that is sent has its method (`POST counter/quote`). */
	read: string;
	/** By what the part matches: its text while the reading isn't there, and once it is. */
	says?: Record<string, readonly [unread: string, read: string]>;
	/** Buttons that are off until it is there. */
	waits?: readonly string[];
	openIt: (shop: ShopAnswers) => Promise<Opened>;
}
/** A sentence's own values are shown after its key: a figure inside a sentence is a figure too. */
export const valuesShown = {
	provide: TRANSLOCO_MISSING_HANDLER,
	useValue: {
		handle: (key: string, _: unknown, values?: Record<string, unknown>) =>
			[key, ...Object.values(values ?? {})].join(' '),
	},
};
export const figure = <T>(one: Omit<UnreadFigure, 'openIt'> & Opening<T>): UnreadFigure => ({
	...one,
	openIt: (shop) =>
		openPage(shop, { ...one, with: { ...one.with, providers: [valuesShown, ...(one.with?.providers ?? [])] } }),
});

/** A nought is a figure like any other: it is shown, exported and acted on only once the API has answered. */
export function showsFiguresOnlyWhenRead(figures: UnreadFigure[]): void {
	inAShop();
	it.each(figures)('$name: no figure before its answer', async ({ read, says = {}, waits = [], openIt }) => {
		const shown = (el: HTMLElement) => [
			...Object.keys(says).map((at) => `${at}: ${words(el.querySelector(at))}`),
			...waits.map((at) => `${at}: ${el.querySelector<HTMLButtonElement>(at)?.disabled ? 'off' : 'on'}`),
		];
		const asked = (at: 0 | 1) => [
			...Object.entries(says).map(([part, text]) => `${part}: ${text[at]}`),
			...waits.map((part) => `${part}: ${at ? 'on' : 'off'}`),
		];
		shop.refuses.set(read, 500);
		expect(shown((await openIt(shop)).el)).toEqual(asked(0));
		shop.refuses.delete(read);
		shop.late.set(read.replace(/^\w+ /, ''), 60_000);
		const { el, errors, settle } = await openIt(shop);
		expect(shown(el)).toEqual(asked(0));
		await settle(61_000);
		expect([...errors, ...shown(el)]).toEqual(asked(1));
	});
}

/** A form opened for a saved record, by the id in its address. */
export interface UnreadForm {
	name: string;
	read: string;
	/** The list it is read out of, without it, where the others answer 404. */
	gone?: unknown;
	save: string;
	/** Where Save sends it, and what of the record goes with it. */
	saved: { url: string; body: object };
	/** What it asks by sending (a preview), which saves nothing. */
	asks?: string;
	openIt: (shop: ShopAnswers) => Promise<Opened>;
}
/** `fill` is what a person types into the form while the record isn't there, or is typed over once it is. */
export const form = <T>(one: Omit<UnreadForm, 'openIt'> & Opening<T> & { fill: (page: T) => void }): UnreadForm => ({
	...one,
	openIt: (shop) => openPage(shop, { ...one, open: one.fill }),
});

/** A form saves over its record, or beside it, only once the record is read into it: until then nothing is sent. */
export function savesOnlyWhatWasRead(forms: UnreadForm[]): void {
	inAShop();
	it.each(forms)('$name: nothing is saved before it is read', async ({ read, gone, save, saved, asks, openIt }) => {
		const button = (el: HTMLElement) => el.querySelector<HTMLButtonElement>(save);
		const press = async ({ el, settle }: Opened) => {
			button(el)?.click();
			await settle();
			return shop.sent.filter(({ url }) => url !== asks);
		};
		const said = ({ el }: Opened) => [
			words(el.querySelector('app-read-failed')),
			words(el.querySelector('app-record-missing')),
			!!button(el),
		];
		const answers = shop.answers;
		shop.refuses.set(read, 500);
		const form = await openIt(shop);
		expect(await press(form)).toEqual([]);
		// A record's reading is asked for three times more before it counts as failed.
		await form.settle(10_000);
		expect(await press(form)).toEqual([]);
		expect(said(form)).toEqual([`${FAILED} try_again`, '', false]);

		shop.refuses.delete(read);
		shop.late.set(read, 60_000);
		form.el.querySelector<HTMLButtonElement>('app-read-failed button')?.click();
		await form.settle();
		expect([...form.errors, button(form.el)?.disabled]).toEqual([true]);
		await form.settle(61_000);
		// What the record itself makes the form ask, such as the choices of its day.
		await form.settle();
		expect([...form.errors, button(form.el)?.disabled]).toEqual([false]);
		expect(await press(form)).toMatchObject([saved]);

		shop.late.clear();
		if (gone === undefined) shop.refuses.set(read, 404);
		else answers.set(read, gone);
		expect(said(await openIt(shop))).toEqual([
			'',
			expect.stringMatching(/^(answer_not_found|ur_role_missing|setup_problem_(coupon|zone)_not_found)$/),
			false,
		]);
	});
}
