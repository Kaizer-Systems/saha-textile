import type { CategoryUseKind } from '@saha-textile/contracts';

import { apiIssues } from '@core/purchasing/purchasing-format';

/** What people call each kind of thing that can name a category; where its page has a name, that name. */
const KIND_WORDS: Readonly<Record<CategoryUseKind, string>> = {
	sale: 'tag_use_sale',
	launch: 'tag_use_launch',
	coupon: 'tag_use_coupon',
	zone: 'zone_edit_title',
	delivery_exception: 'category_use_delivery_exception',
	delivery_rules: 'category_use_delivery_rules',
	commission_rules: 'category_use_commission_rules',
	set: 'bundle',
	faq: 'lang_area_faqs',
	search_word: 'search_words_page',
	show_first: 'category_use_show_first',
	page: 'tag_use_page',
};

/**
 * Everything that still names a category that can't be deleted, for `prod_problem_category_in_use`: "Sale: Puja; Coupon:
 * SILK10 (not in use at present); Page: Home › Winter". The API sends an issue for each kind of thing, with its names.
 */
export function categoryUses(error: unknown, translate: (key: string, params?: object) => string): string {
	return apiIssues(error)
		.map(({ params = {} }) => {
			const { kind, names, resting, pageType } = params;
			const page = pageType ? `${translate(`pb_page_${pageType}`)} › ` : '';
			const what = translate(KIND_WORDS[kind as CategoryUseKind]);
			const use = names ? `${what}: ${page}${names}` : what;
			return resting ? translate('category_use_resting', { use }) : use;
		})
		.join('; ');
}
