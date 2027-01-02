import type { ProductOptionGroup, ProductOptionTerm } from '@saha-textile/contracts';
import { describe, expect, it } from 'vitest';

import {
	attributesPickedAnew,
	optionGroupsAsSaved,
	picturesOfForm,
	valueCorrections,
	withCorrections,
} from '../src/catalog/attribute-values';

describe('what a save of an attribute corrects in the products that offer its values', () => {
	const red = { code: 'red', hex: '#b00020', swatchAssetId: 'med_1', swatchVersionId: 'cut_1' };

	it('is nothing when a value stands as it did, is new, or was taken off', () => {
		expect(valueCorrections([red, { code: 'blue' }], [{ ...red }, { code: 'green', hex: '#00aa00' }])).toEqual([]);
	});

	it('is the shade that changed, came or went', () => {
		expect(valueCorrections([red], [{ ...red, hex: '#c00020' }])).toEqual([
			{ termCode: 'red', was: { hex: '#b00020' }, becomes: { hex: '#c00020' } },
		]);
		expect(valueCorrections([{ code: 'red' }], [{ code: 'red', hex: '#c00020' }])).toEqual([
			{ termCode: 'red', was: { hex: undefined }, becomes: { hex: '#c00020' } },
		]);
		expect(valueCorrections([{ code: 'red', hex: '#c00020' }], [{ code: 'red' }])).toEqual([
			{ termCode: 'red', was: { hex: '#c00020' }, becomes: { hex: undefined } },
		]);
	});

	it('is all the colours of a value together, whichever of them changed, came, went or changed places', () => {
		const both = { code: 'red', hex: '#b00020', moreHex: ['#2e7d32'] };
		const was = { hex: '#b00020', moreHex: ['#2e7d32'] };
		expect(valueCorrections([both], [{ ...both, moreHex: ['#2e7d32'] }])).toEqual([]);
		for (const becomes of [
			{ hex: '#b00020', moreHex: ['#1b5e20'] },
			{ hex: '#b00020', moreHex: ['#2e7d32', '#ffffff'] },
			{ hex: '#2e7d32', moreHex: ['#b00020'] },
			{ hex: '#b00020' },
		])
			expect(valueCorrections([both], [{ code: 'red', ...becomes }])).toEqual([
				{ termCode: 'red', was, becomes: { moreHex: undefined, ...becomes } },
			]);
		expect(valueCorrections([{ code: 'red', hex: '#b00020' }], [both])).toEqual([
			{ termCode: 'red', was: { hex: '#b00020', moreHex: undefined }, becomes: was },
		]);
	});

	it('is the picture and its cut together, whichever of the two changed', () => {
		const was = { swatchAssetId: 'med_1', swatchVersionId: 'cut_1' };
		expect(valueCorrections([red], [{ ...red, swatchVersionId: 'cut_2' }])).toEqual([
			{ termCode: 'red', was, becomes: { swatchAssetId: 'med_1', swatchVersionId: 'cut_2' } },
		]);
		expect(valueCorrections([red], [{ code: 'red', hex: red.hex, swatchAssetId: 'med_2' }])).toEqual([
			{ termCode: 'red', was, becomes: { swatchAssetId: 'med_2', swatchVersionId: undefined } },
		]);
	});

	it('is the second line of each language by itself', () => {
		const before = { code: 'm', subLabel: { en: 'Medium', bn: 'মাঝারি' } };
		expect(valueCorrections([before], [{ code: 'm', subLabel: { en: 'Medium, 38 in', bn: 'মাঝারি' } }])).toEqual([
			{ termCode: 'm', was: { 'subLabel.en': 'Medium' }, becomes: { 'subLabel.en': 'Medium, 38 in' } },
		]);
		expect(valueCorrections([{ code: 'm', subLabel: { en: 'Medium' } }], [before])).toEqual([
			{ termCode: 'm', was: { 'subLabel.bn': undefined }, becomes: { 'subLabel.bn': 'মাঝারি' } },
		]);
		expect(valueCorrections([before], [{ code: 'm' }])).toEqual([
			{ termCode: 'm', was: { 'subLabel.en': 'Medium' }, becomes: { 'subLabel.en': undefined } },
			{ termCode: 'm', was: { 'subLabel.bn': 'মাঝারি' }, becomes: { 'subLabel.bn': undefined } },
		]);
	});
});

describe('the option groups a save of the product form writes', () => {
	const value = (code: string, over: Partial<ProductOptionTerm> = {}): ProductOptionTerm => ({
		code,
		label: { en: code },
		isBase: false,
		addonTemplateIds: [],
		requiresMeasurements: false,
		sortOrder: 0,
		...over,
	});
	const options = (attributeCode: string, terms: ProductOptionTerm[], en = attributeCode): ProductOptionGroup => ({
		attributeCode,
		label: { en },
		semanticRole: 'named_add_on',
		displayStyle: 'rectangle',
		requiredSelection: false,
		defaultTermCode: null,
		terms,
	});
	const attribute = (code: string, en: string, terms: object[]) => ({ code, label: { en }, terms: terms as never });
	const colour = attribute('colour', 'Shade', [
		{ code: 'red', label: { en: 'Ruby', bn: 'চুনি' }, hex: '#9b111e', subLabel: { en: 'Deep' } },
		{ code: 'blue', label: { en: 'Sky' } },
	]);

	it('take every name from the attribute, whatever the open form still says', () => {
		const asked = [options('colour', [value('red', { priceDeltaINR: 50 }), value('blue', { sortOrder: 1 })])];
		const { groups, gone } = optionGroupsAsSaved(asked, asked, [colour]);
		expect(gone).toBeNull();
		expect(groups).toEqual([
			options(
				'colour',
				[
					value('red', { label: { en: 'Ruby', bn: 'চুনি' }, priceDeltaINR: 50 }),
					value('blue', { label: { en: 'Sky' }, sortOrder: 1 }),
				],
				'Shade',
			),
		]);
	});

	it('keep the shade and second line a value has on the product, and take those of a value picked now from the attribute', () => {
		const own = value('red', { hex: '#111111', subLabel: { en: 'Own' } });
		const old = value('red', { hex: '#b00020', subLabel: { en: 'Old' } });
		const colours = (asked: ProductOptionTerm, stored: ProductOptionTerm[]) =>
			optionGroupsAsSaved([options('colour', [asked])], [options('colour', stored)], [colour]).groups[0]?.terms;
		expect(colours(old, [own])).toMatchObject([{ hex: '#111111', subLabel: { en: 'Own' } }]);
		expect(colours(old, [])).toMatchObject([{ hex: '#9b111e', subLabel: { en: 'Deep' } }]);
		// One that has neither gets neither back from an older form.
		expect(colours(old, [value('red')])).toEqual([value('red', { label: { en: 'Ruby', bn: 'চুনি' } })]);
	});

	it('keep the further colours of a value with its first one, whatever an older form says of them', () => {
		const two = attribute('colour', 'Colour', [
			{ code: 'red', label: { en: 'red' }, hex: '#9b111e', moreHex: ['#ffffff'] },
		]);
		const own = value('red', { hex: '#111111', moreHex: ['#222222'] });
		const terms = (asked: ProductOptionTerm, stored: ProductOptionTerm[]) =>
			optionGroupsAsSaved([options('colour', [asked])], [options('colour', stored)], [two]).groups[0]?.terms;
		expect(terms(value('red', { hex: '#333333' }), [own])).toEqual([own]);
		expect(terms(own, [])).toEqual([value('red', { hex: '#9b111e', moreHex: ['#ffffff'] })]);
		// A product whose value has one colour gets no second one from a form.
		expect(terms(own, [value('red', { hex: '#333333' })])).toEqual([value('red', { hex: '#333333' })]);
	});

	it('come in the order of fields a product is stored with, so that nothing looks changed that is not', () => {
		const full = value('red', { label: { en: 'Ruby', bn: 'চুনি' }, hex: '#9b111e', swatchAssetId: 'med_1' });
		const { code, label, isBase, hex, ...rest } = full;
		const moreHex = ['#ffffff'];
		const stored = [
			options('colour', [{ code, label, subLabel: { en: 'Deep' }, isBase, hex, moreHex, ...rest }], 'Shade'),
		];
		expect(JSON.stringify(optionGroupsAsSaved(stored, stored, [colour]).groups)).toBe(JSON.stringify(stored));
	});

	describe('from a form with a picture that is gone from Media', () => {
		const old = { swatchAssetId: 'med_old', swatchVersionId: 'cut_old' };
		const now = { swatchAssetId: 'med_new', swatchVersionId: 'cut_new' };
		const shades = attribute('colour', 'Colour', [
			{ code: 'red', label: { en: 'red' }, ...now },
			{ code: 'blue', label: { en: 'blue' }, swatchAssetId: 'med_blue' },
			{ code: 'green', label: { en: 'green' } },
		]);
		const saved = (asked: ProductOptionTerm[], stored: ProductOptionTerm[], ...gone: string[]) =>
			optionGroupsAsSaved([options('colour', asked)], [options('colour', stored)], [shades], new Set(gone));

		it('names the pictures to look for: those the product as stored does not have for that value', () => {
			const form = [
				options('colour', [value('red', old), value('blue', old), value('green', now), value('grey')]),
			];
			expect(picturesOfForm(form, [options('colour', [value('red', old), value('green', old)])])).toEqual([
				'med_old',
				'med_new',
			]);
			expect(picturesOfForm(form, form)).toEqual([]);
		});

		it('keep the picture and cut the product has, and take the attribute’s for a value picked now', () => {
			const asked = [value('red', { ...old, priceDeltaINR: 50 }), value('blue', old), value('green', old)];
			expect(saved(asked, [value('red', now)], 'med_old').groups[0]?.terms).toEqual([
				value('red', { ...now, priceDeltaINR: 50 }),
				value('blue', { swatchAssetId: 'med_blue' }),
				value('green'),
			]);
			expect(saved([value('grey', old)], [], 'med_old').groups[0]?.terms).toEqual([value('grey')]);
		});

		it('take every other picture from the form, and one that was left as it was is no change by hand', () => {
			expect(saved([value('red', old)], [value('red', now)]).groups[0]?.terms).toEqual([value('red', old)]);
			const gone = { attribute: 'Colour', value: 'grey' };
			expect(saved([value('grey', old)], [value('grey', now)], 'med_old').gone).toBeNull();
			expect(saved([value('grey', old)], [value('grey', now)]).gone).toEqual(gone);
		});
	});

	describe('before the product’s turn to follow a changed attribute has come', () => {
		const red = { code: 'red', hex: '#b00020', swatchAssetId: 'med_1', swatchVersionId: 'cut_1' };
		const ruby = { code: 'red', hex: '#9b111e', swatchAssetId: 'med_2', subLabel: { en: 'Deep', bn: 'গাঢ়' } };
		const garnet = { ...ruby, hex: '#733635', subLabel: { bn: 'গাঢ়' } };
		const of = (code: string, ...steps: Parameters<typeof valueCorrections>[0]) =>
			steps
				.slice(1)
				.flatMap((step, at) =>
					valueCorrections([steps[at]!], [step]).map((correction) => ({ code, correction })),
				);
		const both = of('colour', red, ruby, garnet);
		const { code: _code, ...was } = red;
		const { code: _same, ...now } = garnet;

		it('carry what was corrected, through every change that waits, as the product would get it in its turn', () => {
			const groups = [options('colour', [value('red', { ...was, priceDeltaINR: 50 }), value('blue', was)])];
			const corrected = [options('colour', [value('red', { ...now, priceDeltaINR: 50 }), value('blue', was)])];
			expect(withCorrections(groups, both)).toEqual(corrected);
			// A second time, in its turn, changes nothing more; another attribute's corrections change nothing.
			expect(withCorrections(corrected, both)).toEqual(corrected);
			expect(withCorrections(groups, of('weave', red, ruby))).toEqual(groups);
			expect(withCorrections(groups, [])).toEqual(groups);
		});

		it('carry all the colours of a value, or none where the product has others of its own', () => {
			const two = { hex: '#b00020', moreHex: ['#2e7d32'] };
			const three = { hex: '#b00020', moreHex: ['#2e7d32', '#ffffff'] };
			const steps = of(
				'colour',
				{ code: 'red', hex: '#b00020' },
				{ code: 'red', ...two },
				{ code: 'red', ...three },
			);
			const after = (asked: Partial<ProductOptionTerm>) =>
				withCorrections([options('colour', [value('red', asked)])], steps)[0]?.terms;
			expect(after({ hex: '#b00020' })).toEqual([value('red', three)]);
			expect(after(two)).toEqual([value('red', three)]);
			const own = { hex: '#b00020', moreHex: ['#111111'] };
			expect(after(own)).toEqual([value('red', own)]);
			const back = of('colour', { code: 'red', ...three }, { code: 'red', hex: '#b00020' });
			expect(withCorrections([options('colour', [value('red', three)])], back)[0]?.terms).toEqual([
				value('red', { hex: '#b00020' }),
			]);
		});

		it('keep what the product chose itself, and lose what the attribute no longer has', () => {
			const own = value('red', { ...was, swatchVersionId: 'cut_own' });
			expect(withCorrections([options('colour', [own])], both)[0]?.terms).toEqual([
				value('red', { ...now, swatchAssetId: 'med_1', swatchVersionId: 'cut_own' }),
			]);
			const bare = of('colour', { ...red, subLabel: { en: 'Soft' } } as never, { code: 'red' });
			const soft = value('red', { ...was, subLabel: { en: 'Soft' } });
			expect(withCorrections([options('colour', [soft])], bare)[0]?.terms).toEqual([value('red')]);
		});
	});

	describe('with a value its attribute no longer has', () => {
		const green = value('green', { label: { en: 'Sea green' }, hex: '#00aa00' });
		const save = (asked: ProductOptionTerm[], stored: Partial<ProductOptionTerm>[], attributes = [colour]) =>
			optionGroupsAsSaved(
				[options('colour', asked, 'Old name')],
				[options('colour', stored as ProductOptionTerm[])],
				attributes,
			);

		it('name it when the save picks it', () => {
			expect(save([value('blue'), green], [value('blue')]).gone).toEqual({
				attribute: 'Shade',
				value: 'Sea green',
			});
			// The whole attribute was deleted, and nothing of it has an English name.
			const nameless = options('weave', [value('plain', { label: { en: '' } })], '');
			expect(optionGroupsAsSaved([nameless], [], [colour]).gone).toEqual({ attribute: 'weave', value: 'plain' });
		});

		it('name it when the save changes its picture, its price, its measurements or makes it the base', () => {
			for (const change of [
				{ swatchAssetId: 'med_2' },
				{ swatchVersionId: 'cut_2' },
				{ priceDeltaINR: 100 },
				{ requiresMeasurements: true },
				{ addonTemplateIds: ['tpl_1'] },
				{ isBase: true },
			])
				expect(save([{ ...green, ...change }], [green]).gone).toMatchObject({ value: 'Sea green' });
		});

		it('leave it as stored when the form left it alone, wherever it stands in the list', () => {
			const asked = { ...green, label: { en: 'As the form says' }, hex: '#ffffff', sortOrder: 4 };
			const saved = save([asked], [{ ...green, isBase: true }]);
			expect(saved).toEqual({
				gone: null,
				groups: [options('colour', [{ ...green, sortOrder: 4 }], 'Shade')],
			});
			// A product stored before a field was added says the same as the empty one the form sends back.
			expect(save([green], [{ code: 'green', label: { en: 'Sea green' } }]).gone).toBeNull();
			// Its attribute deleted too, long ago.
			expect(save([green], [green], []).gone).toBeNull();
		});
	});

	it('pick an attribute anew when the product did not offer it, or not this value of it', () => {
		const stored = [options('colour', [value('red')]), options('weave', [value('plain')])];
		const asked = [
			options('colour', [value('red'), value('blue')]),
			options('weave', [value('plain')]),
			options('size', [value('m')]),
		];
		expect(attributesPickedAnew(asked, stored)).toEqual(['colour', 'size']);
		expect(attributesPickedAnew(stored, asked)).toEqual([]);
	});
});
