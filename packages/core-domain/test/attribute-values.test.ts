import { describe, expect, it } from 'vitest';

import { valueCorrections } from '../src/catalog/attribute-values';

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
