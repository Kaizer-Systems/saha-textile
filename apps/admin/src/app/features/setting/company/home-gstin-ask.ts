import { gstStateName } from '@saha-textile/core-domain/company';

import { translateCount } from '@shared/pipes/language.pipes';

import type { TranslocoService } from '@jsverse/transloco';
import type { ShopDetailsImpact, ShopDetailsView } from '@saha-textile/contracts';

/** How many suppliers a line names; the others are counted. */
const NAMED = 5;

/** Whether saving this registration gives the shop another GSTIN: it is the home one, or the shop has none yet. */
export const movesHomeGstin = (
	shop: Pick<ShopDetailsView, 'gstin' | 'registrationId'>,
	id: string | null,
	gstin: string,
): boolean => !!shop.gstin && shop.gstin !== gstin && (!shop.registrationId || shop.registrationId === id);

/** X04B: old → new, the State, what happens to purchase tax, and that sent documents keep theirs. */
export function homeGstinAsk(shop: ShopDetailsView, impact: ShopDetailsImpact, gstin: string, words: TranslocoService) {
	const t = (key: string, params: Record<string, unknown> = {}) => words.translate(key, params);
	const code = gstin.slice(0, 2);
	const state = gstStateName(code);
	const to = `${state} (${code})`;
	const from = impact.stateFrom ? `${impact.stateFrom.name} (${impact.stateFrom.code})` : t('shop_change_none');
	const lang = words.getActiveLang();
	const names = (rows: ShopDetailsImpact['toIntraState']) => {
		const named = new Intl.ListFormat(lang === 'en' ? 'en-IN' : lang, { type: 'conjunction' }).format(
			rows.slice(0, NAMED).map(({ name }) => name),
		);
		return rows.length > NAMED ? `${named} ${t('shop_change_and_more', { count: rows.length - NAMED })}` : named;
	};
	const moved = [
		['shop_change_to_intra', impact.toIntraState],
		['shop_change_to_inter', impact.toInterState],
	] as const;
	const suppliers = moved.flatMap(([key, rows]) =>
		rows.length ? [translateCount(words, key, rows.length, { names: names(rows) })] : [],
	);
	return {
		icon: 'ri-shield-keyhole-line',
		title: 'shop_change_title_gstin',
		body: 'shop_change_body',
		yes: 'shop_change_yes_gstin',
		items: [
			t('shop_change_gstin', { from: shop.gstin, to: gstin }),
			...(impact.stateChanges
				? [
						t('shop_change_state', { from, to }),
						...(suppliers.length ? suppliers : [t('shop_change_no_supplier_moves')]),
					]
				: [t('shop_change_state_same', { state: to }), t('shop_change_tax_same', { state })]),
			t('shop_change_docs'),
		],
		more: t('shop_change_note'),
	};
}
