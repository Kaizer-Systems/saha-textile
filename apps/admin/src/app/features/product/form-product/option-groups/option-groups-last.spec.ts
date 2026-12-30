import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { SwatchPictures } from '@core/catalog/swatch-pictures';
import { MediaGateway } from '@core/media/media.gateway';

import { OptionGroups, groupsWithoutBase, withBase } from './option-groups';

import type { ProductOptionGroup, ProductOptionTerm } from '@saha-textile/contracts';

const both = { en: 'Red', bn: 'লাল' };

const term = (code: string, extra: Record<string, unknown> = {}) =>
	({
		code,
		label: both,
		isBase: false,
		addonTemplateIds: [],
		requiresMeasurements: false,
		sortOrder: 0,
		...extra,
	}) as unknown as ProductOptionTerm;

const group = (terms: ProductOptionTerm[]) =>
	({
		attributeCode: 'color',
		label: both,
		semanticRole: 'variation_axis',
		displayStyle: 'picture_row',
		requiredSelection: false,
		defaultTermCode: null,
		terms,
	}) as unknown as ProductOptionGroup;

const definition = {
	id: 'attr_color',
	code: 'color',
	label: both,
	defaultRole: 'variation_axis',
	defaultDisplayStyle: 'color_swatch',
	valueType: 'color',
	terms: [
		{
			code: 'cut',
			label: both,
			slug: 'cut',
			swatchAssetId: 'a1',
			swatchVersionId: 'swatch_1x1.as_is',
			aliases: [],
			isBase: false,
			hidden: false,
		},
	],
};

function mount(groups: ProductOptionGroup[], result: Promise<unknown> = Promise.reject(new Error('closed'))) {
	result.catch(() => undefined);
	const start = vi.fn();
	const modals = { open: vi.fn(() => ({ componentInstance: { start }, result })) };
	const media = { get: vi.fn(() => throwError(() => new Error('gone'))) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{
				provide: TranslocoService,
				useValue: { translate: (key: string) => key, selectTranslation: () => of({}) },
			},
			{ provide: NgbModal, useValue: modals },
			{ provide: MediaGateway, useValue: media },
			{ provide: SwatchPictures, useValue: { need: vi.fn(), url: () => null } },
		],
	});
	TestBed.overrideComponent(OptionGroups, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(OptionGroups);
	fixture.componentRef.setInput('groups', groups);
	fixture.componentRef.setInput('definitions', [definition]);
	fixture.componentRef.setInput('locale', 'bn');
	fixture.detectChanges();
	TestBed.tick();
	return { page: fixture.componentInstance, fixture, modals, media, start };
}

describe('the base value of an add-on group', () => {
	const addOn = (terms: ProductOptionTerm[], defaultTermCode: string | null = null) => ({
		...group(terms),
		semanticRole: 'named_add_on' as const,
		defaultTermCode,
	});
	const marks = (row: ProductOptionGroup) => row.terms.filter((one) => one.isBase).map((one) => one.code);

	it('is the value chosen, marked on that value and on no other', () => {
		const based = withBase(addOn([term('none', { isBase: true }), term('fall')], 'fall'));
		expect([based.defaultTermCode, marks(based)]).toEqual(['fall', ['fall']]);
	});

	it('starts on the attribute’s own “none” value when the chosen one is gone, else waits to be chosen', () => {
		const started = withBase(addOn([term('none', { isBase: true }), term('fall')], 'gone'));
		expect([started.defaultTermCode, marks(started)]).toEqual(['none', ['none']]);
		const waiting = withBase(addOn([term('fall')]));
		expect([waiting.defaultTermCode, marks(waiting)]).toEqual([null, []]);
		expect(groupsWithoutBase([waiting, started, group([term('red')])])).toEqual([waiting]);
	});

	it('keeps another group’s starting value while it is still offered, and forgets it after', () => {
		const colour = (defaultTermCode: string) => ({ ...group([term('red')]), defaultTermCode });
		const kept = colour('red');
		expect(withBase(kept)).toBe(kept);
		expect(withBase(colour('blue')).defaultTermCode).toBeNull();
	});
});

describe('OptionGroups: the last cases', () => {
	it('keeps a picture it cannot fetch as unknown, and names a value with no name by its code', () => {
		const { page, media } = mount([group([term('red', { swatchAssetId: 'gone' })])]);
		expect(media.get).toHaveBeenCalledWith('gone');
		expect(page.tiles().has('gone')).toBe(false);
		expect(page.termLabel(term('plain', { label: {} }))).toBe('plain');
	});

	it('keeps a value without any name on the list by its code, and says when Settings has it no more', () => {
		const { page, fixture } = mount([group([term('plain', { label: {} })])]);
		expect(page.valueOptions()[0]?.map((row) => row.label)).toEqual(['option_value_off_list', 'লাল']);
		fixture.componentRef.setInput('definitions', []);
		expect(page.valueOptions()[0]).toEqual([{ value: 'plain', label: 'plain' }]);
	});

	it('a picked value brings its cut picture with the cut’s own version', () => {
		const { page } = mount([group([])]);
		page.pick(0, page.groups()[0] as ProductOptionGroup, { value: ['cut'] } as never);
		expect(page.groups()[0]?.terms[0]).toMatchObject({
			swatchAssetId: 'a1',
			swatchVersionId: 'swatch_1x1.as_is',
		});
	});

	it('a cut popup closed without a picture changes nothing, and sends no price for a value without one', async () => {
		const red = term('red', { swatchAssetId: 'p1' });
		const { page, start } = mount([group([red])]);
		await page.openCut(0, page.groups()[0] as ProductOptionGroup, red);
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ pictureId: 'p1', price: null }));
		expect(page.groups()[0]?.terms[0]).toBe(red);
	});

	it('the Media picker: closed, empty, or a picture with no thumbnail', async () => {
		const red = term('red');
		const closed = mount([group([red])]);
		await closed.page.openLibrary(0, 'red');
		expect(closed.page.groups()[0]?.terms[0]).toBe(red);
		const empty = mount([group([red])], Promise.resolve([]));
		await empty.page.openLibrary(0, 'red');
		expect(empty.page.groups()[0]?.terms[0]).toBe(red);
		const bare = mount([group([red])], Promise.resolve([{ assetId: 'lib', thumbnailUrl: null, versionId: null }]));
		await bare.page.openLibrary(0, 'red');
		expect(bare.page.tiles().get('lib')).toBe('');
		expect(bare.page.groups()[0]?.terms[0]).toMatchObject({ swatchAssetId: 'lib' });
	});
});
