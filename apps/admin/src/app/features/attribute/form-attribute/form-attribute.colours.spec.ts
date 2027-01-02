import { readFileSync } from 'node:fs';

import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoService } from '@jsverse/transloco';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { ActiveLanguages } from '@core/i18n/active-languages';
import { MediaGateway } from '@core/media/media.gateway';
import { AttributeService } from '@data-access/services/attribute.service';
import { NotificationService } from '@data-access/services/notification.service';

import { FormAttribute } from './form-attribute';

import type { AttributeDefinitionTerm } from '@saha-textile/contracts';

const WORDS: Record<string, Record<string, string>> = Object.fromEntries(
	['en', 'bn'].map((locale) => [
		locale,
		JSON.parse(readFileSync(`public/assets/i18n/${locale}.json`, 'utf8')) as Record<string, string>,
	]),
);
const [BLACK, GREEN, RED, WHITE] = ['#000000', '#2e7d32', '#d32f2f', '#ffffff'];

const saved = (code: string, label: Record<string, string>, colours: Partial<AttributeDefinitionTerm>) =>
	({ code, slug: code, label, aliases: [], isBase: false, hidden: false, ...colours }) as AttributeDefinitionTerm;

/** The form of an attribute in the colour look, with the admin's own words; without values it has one empty row. */
function open(values: AttributeDefinitionTerm[] = []) {
	const service = {
		getDefinitions: () =>
			of([
				{
					code: 'colour',
					label: { en: 'Colour', bn: 'রং' },
					defaultRole: 'variation_axis',
					defaultDisplayStyle: 'color_swatch',
					valueType: 'term',
					terms: values,
				},
			]),
		saveAttribute: vi.fn((_body: { terms: AttributeDefinitionTerm[] }) => of({})),
	};
	const toasts = { showError: vi.fn() };
	const loaded = vi.fn((locale: string) => (locale === 'bn' ? throwError(() => new Error('offline')) : of({})));
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: AttributeService, useValue: service },
			{ provide: Router, useValue: { navigateByUrl: vi.fn() } },
			{ provide: ActivatedRoute, useValue: { params: of({ id: 'colour' }) } },
			{ provide: QueryClient, useValue: { invalidateQueries: vi.fn() } },
			{ provide: NotificationService, useValue: toasts },
			{
				provide: TranslocoService,
				useValue: {
					translate: (key: string, params: Record<string, string> = {}, locale = 'en') =>
						WORDS[locale]?.[key]?.replace(/\{\{(\w+)\}\}/g, (_, name: string) => params[name] as string),
					selectTranslation: () => of({}),
					getTranslation: (locale: string) => WORDS[locale] ?? {},
					load: loaded,
				},
			},
			{ provide: MediaGateway, useValue: {} },
			// Hindi is a language of the shop that the admin has no words in.
			{ provide: ActiveLanguages, useValue: { list: () => ['en', 'bn', 'hi'], adminList: () => ['en', 'bn'] } },
		],
	});
	TestBed.overrideComponent(FormAttribute, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(FormAttribute);
	fixture.componentRef.setInput('type', 'edit');
	fixture.detectChanges();
	TestBed.tick();
	const page = fixture.componentInstance;
	if (!values.length) page.add();
	const row = (index = 0) => page.terms()[index] as AttributeDefinitionTerm;
	return {
		page,
		service,
		toasts,
		loaded,
		row,
		plus: (index = 0) => page.addColour(index, row(index)),
		off: (at: number, index = 0) => page.takeOffColour(index, row(index), at),
		pick: (at: number, value: string, index = 0) => {
			const box = { value };
			page.setColour(index, row(index), at, box);
			return box.value;
		},
		colours: (index = 0) => page.coloursOf(row(index)),
	};
}

describe('the colours of an attribute’s value', () => {
	it('start with one, grow to four with "+", and come off again one by one', () => {
		const { row, plus, off, pick, colours, page } = open();
		expect(colours()).toEqual([BLACK]);
		expect(row()).not.toHaveProperty('hex');
		pick(0, GREEN!);
		expect(row()).toMatchObject({ hex: GREEN });
		expect(row()).not.toHaveProperty('moreHex');
		plus();
		plus();
		plus();
		// The next colours with a name that the value doesn't have: white, black, red.
		expect(colours()).toEqual([GREEN, WHITE, BLACK, RED]);
		expect(colours()).toHaveLength(page.coloursMax);
		off(0);
		expect(row()).toMatchObject({ hex: WHITE, moreHex: [BLACK, RED] });
		// A colour taken off and added again stands last: that is how their order is changed.
		off(0);
		plus();
		expect(colours()).toEqual([BLACK, RED, WHITE]);
		off(2);
		off(1);
		expect(row()).toMatchObject({ hex: BLACK });
		expect(row()).not.toHaveProperty('moreHex');
	});

	it('are each there once: a colour the value has already is put back, and said', () => {
		const { row, plus, pick, toasts } = open([saved('black', { en: 'Black' }, { hex: '#2E7D32' })]);
		plus();
		expect(pick(1, GREEN!)).toBe(WHITE);
		expect(toasts.showError).toHaveBeenCalledWith(WORDS['en']?.['colour_twice']);
		expect(row()).toMatchObject({ hex: '#2E7D32', moreHex: [WHITE] });
		expect(pick(1, WHITE!)).toBe(WHITE);
		expect(toasts.showError).toHaveBeenCalledTimes(1);
	});

	it('show in the preview all together', () => {
		const { page } = open([saved('bg', { en: 'Black and green' }, { hex: BLACK, moreHex: [GREEN!] })]);
		expect(page.previewValues()).toMatchObject([{ label: 'Black and green', hex: BLACK, moreHex: [GREEN] }]);
	});
});

describe('the name a new value gets from its colours', () => {
	it('is written in every language the admin has words in, with the address word, and follows the colours', () => {
		const { page, row, plus, off, pick, loaded } = open();
		expect(loaded.mock.calls).toEqual([['en'], ['bn']]);
		pick(0, '#010101');
		expect(row()).toMatchObject({ label: { en: 'Black', bn: 'কালো' }, slug: 'black' });
		plus();
		pick(1, GREEN!);
		expect(row().label).toEqual({ en: 'Black and green', bn: 'কালো ও সবুজ' });
		expect(row().slug).toBe('black-green');
		plus();
		expect(row()).toMatchObject({ label: { en: 'Black, green and white' }, slug: 'black-green-white' });
		off(0);
		expect(row()).toMatchObject({ label: { en: 'Green and white', bn: 'সবুজ ও সাদা' }, slug: 'green-white' });
		expect(page.nameGaps()).toBeDefined();
	});

	it('stays as somebody wrote it, each language and the address word by itself', () => {
		const { page, row, plus, pick } = open();
		pick(0, '#010101');
		page.setName(0, row(), 'Salt and pepper');
		expect(row().slug).toBe('salt-and-pepper');
		plus();
		// The name is theirs; its address word leaves the "and" out, as for every value of several colours.
		expect(row()).toMatchObject({ label: { en: 'Salt and pepper', bn: 'কালো ও সাদা' }, slug: 'salt-pepper' });
		page.setName(0, row(), 'Chalk and slate');
		expect(row().slug).toBe('chalk-slate');
		page.setSlug(0, 'monochrome');
		pick(1, GREEN!);
		expect(row()).toMatchObject({ label: { en: 'Chalk and slate', bn: 'কালো ও সবুজ' }, slug: 'monochrome' });
	});

	it('leaves a name that was typed before the colours were picked', () => {
		const { page, row, plus, pick } = open();
		page.setName(0, row(), 'Panda');
		pick(0, '#010101');
		plus();
		expect(row()).toMatchObject({ label: { en: 'Panda', bn: 'কালো ও সাদা' }, slug: 'panda', moreHex: [WHITE] });
	});

	it('waits for the attribute’s own word: a colour whose value has no English name proposes none in English', () => {
		const chalk = saved('chalk', { bn: 'খড়ি' }, { hex: WHITE });
		const { row, plus } = open([saved('', {}, { hex: BLACK }), chalk]);
		plus();
		expect(row()).toMatchObject({ label: { bn: 'কালো ও খড়ি' }, slug: '', moreHex: [WHITE] });
		expect(row().label).not.toHaveProperty('en');
	});

	it('uses what the attribute itself calls a colour', () => {
		const kajal = saved('kajal', { en: 'Kajal', bn: 'কাজল' }, { hex: '#0a0a0a' });
		const { page, row, plus, pick, service } = open([kajal]);
		page.add();
		pick(0, '#0a0a0a', 1);
		plus(1);
		expect(row(1)).toMatchObject({ label: { en: 'Kajal and white', bn: 'কাজল ও সাদা' }, slug: 'kajal-white' });
		page.setSlug(1, '');
		page.setName(1, row(1), 'Kajal and white');
		page.terms.update(([first, second]) => [first!, { ...second!, slug: '' }]);
		page.submit();
		const [body] = service.saveAttribute.mock.calls[0] ?? [];
		expect(body?.terms[1]).toMatchObject({ code: 'kajal-white', slug: 'kajal-white', moreHex: [WHITE] });
	});
});

describe('the name of a saved value', () => {
	it('stays when its one colour is corrected, and its address word always does', () => {
		const { row, pick, plus, off } = open([saved('black', { en: 'Black', bn: 'কালো' }, { hex: BLACK })]);
		pick(0, RED!);
		expect(row()).toMatchObject({ hex: RED, label: { en: 'Black', bn: 'কালো' } });
		pick(0, BLACK!);
		// A second colour makes it another colour: the name that was the colour's own word follows, the code doesn't.
		plus();
		expect(row()).toMatchObject({
			label: { en: 'Black and white', bn: 'কালো ও সাদা' },
			slug: 'black',
			code: 'black',
		});
		off(1);
		expect(row()).toMatchObject({ label: { en: 'Black', bn: 'কালো' }, slug: 'black' });
	});

	it('that somebody wrote stays with any colours', () => {
		const { row, plus } = open([saved('midnight', { en: 'Midnight' }, { hex: '#0b1f4b' })]);
		plus();
		expect(row().label).toEqual({ en: 'Midnight', bn: 'নেভি ব্লু ও সাদা' });
	});
});
