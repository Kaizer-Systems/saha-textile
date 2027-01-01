import { describe, expect, it } from 'vitest';

import { said } from '@core/accounts/refused-screen.testing';
import { shippedWords } from '@core/accounts/shipped-words.testing';

import { homeGstinAsk, movesHomeGstin } from './home-gstin-ask';

import type { TranslocoService } from '@jsverse/transloco';
import type { ShopDetailsImpact, ShopDetailsView } from '@saha-textile/contracts';

/** What another GSTIN of the home registration changes, asked before it is saved (X04B, owner round 2026-11-18, S2 A). */
const OLD = '19AAPFS4821K1ZM';
const shop = { gstin: OLD, registrationId: 'gst_home' } as ShopDetailsView;
const bengal = { code: '19', name: 'West Bengal' };
const maharashtra = { code: '27', name: 'Maharashtra' };
const suppliers = (...names: string[]) => names.map((name) => ({ id: name, name }));
const impact = (over: Partial<ShopDetailsImpact> = {}): ShopDetailsImpact => ({
	problem: null,
	expectedLastCharacter: null,
	pan: 'AAPFS4821K',
	stateFrom: bengal,
	stateTo: maharashtra,
	stateChanges: true,
	toIntraState: [],
	toInterState: [],
	...over,
});
const words = (lang: 'en' | 'bn') =>
	({
		translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
		getActiveLang: () => lang,
		getTranslation: () => shippedWords(lang, /^shop_change_/),
	}) as unknown as TranslocoService;
const items = (made: Partial<ShopDetailsImpact>, gstin: string, lang: 'en' | 'bn' = 'en') =>
	homeGstinAsk(shop, impact(made), gstin, words(lang)).items;

describe('another GSTIN for the home registration', () => {
	it('is the home one’s own, or the first registration of a shop whose GSTIN had none', () => {
		const NEW = '19AAPFS4821K2ZL';
		expect(movesHomeGstin(shop, 'gst_home', NEW)).toBe(true);
		expect(movesHomeGstin(shop, 'gst_home', OLD)).toBe(false);
		expect(movesHomeGstin(shop, 'gst_other', NEW)).toBe(false);
		expect(movesHomeGstin(shop, null, NEW)).toBe(false);
		expect(movesHomeGstin({ gstin: OLD, registrationId: null }, null, NEW)).toBe(true);
		expect(movesHomeGstin({ gstin: null, registrationId: null }, null, NEW)).toBe(false);
	});

	it('in the same State says that the State and the tax stay', () => {
		const same = { stateTo: bengal, stateChanges: false };
		expect(homeGstinAsk(shop, impact(same), '19AAPFS4821K2ZL', words('en'))).toMatchObject({
			title: 'shop_change_title_gstin',
			yes: 'shop_change_yes_gstin',
			items: [
				'GSTIN: 19AAPFS4821K1ZM → 19AAPFS4821K2ZL',
				'State: West Bengal (19), unchanged',
				'Tax on purchases: unchanged, CGST + SGST from West Bengal suppliers and IGST from others',
				'Documents already sent: keep the old details',
			],
			more: said('en', 'shop_change_note'),
		});
	});

	it('in another State names the suppliers that move, five of them and how many more', () => {
		const moved = {
			toIntraState: suppliers('Asha Weavers'),
			toInterState: suppliers('Bimal', 'Chitra', 'Dipa', 'Ela', 'Farid', 'Gita', 'Hari'),
		};
		const said = items(moved, '27AAPFS4821K1ZP');
		expect(said[1]).toBe('State: West Bengal (19) → Maharashtra (27)');
		expect(said[2]).toBe('1 supplier moves to CGST + SGST: Asha Weavers');
		expect(said[3]).toBe('7 suppliers move to IGST: Bimal, Chitra, Dipa, Ela and Farid and 2 more');
		expect(items(moved, '27AAPFS4821K1ZP', 'bn')[3]).toMatch(/Bimal, Chitra, Dipa, Ela (ও|এবং) Farid/);
	});

	it('says so when no supplier moves, and when the State before was not known', () => {
		expect(items({ stateFrom: null }, '27AAPFS4821K1ZP').slice(1, 3)).toEqual([
			'State: none → Maharashtra (27)',
			'Tax on purchases: no supplier changes between CGST + SGST and IGST',
		]);
	});
});
