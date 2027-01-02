import { apiIssues } from '@core/purchasing/purchasing-format';

/**
 * Refusals said the same way on every admin page, each by its own words `refused_<code>`: something that isn't there any
 * more, a name or web address the shop needs first, a choice that was deleted meanwhile, a step the record's state
 * doesn't allow. The one notice for a failed call says them (`ErrorService`), so a page with a general notice of its own
 * leaves that one out (`codedRefusalKey`). A request check of `packages/contracts` sends its code as the message, so
 * that is read too. `pnpm check:refusal-words` reads this list.
 */
export const SAID_REFUSALS: ReadonlySet<string> = new Set([
	'activation_email_needed',
	'activation_phone_needed',
	'address_not_found',
	'app_store_address_wrong',
	'app_store_unreachable',
	'attribute_in_use',
	'attribute_not_found',
	'attribute_values_in_use',
	'badge_pinned_and_hidden',
	'banner_ends_before_start',
	'banner_not_found',
	'banner_phone_picture_needed',
	'blog_category_not_found',
	'blog_picture_needs_cover',
	'blog_post_not_found',
	'blog_tag_not_found',
	'category_not_found',
	'category_parent_has_no_address',
	'category_under_itself',
	'customer_activation_needed',
	'customer_already_active',
	'customer_contact_change_unavailable',
	'customer_identifier_taken',
	'customer_not_found',
	'customer_orders_open',
	'customer_restore_email_taken',
	'customer_restore_phone_taken',
	'customer_wallet_has_money',
	'deleted_customer_not_found',
	'document_too_large',
	'document_too_slow',
	'english_address_needed',
	'english_and_bengali_needed',
	'english_name_needed',
	'english_title_needed',
	'event_is_over',
	'event_link_wrong',
	'event_not_a_draft',
	'event_not_a_sale',
	'event_not_found',
	'event_not_published',
	'event_not_waiting',
	'exception_not_found',
	'extra_permission_not_held',
	'free_item_is_bundle',
	'image_profile_not_found',
	'lead_time_needed',
	'made_to_order_live_only',
	'measure_min_above_max',
	'measure_step_uneven',
	'media_file_not_found',
	'media_folder_not_found',
	'media_upload_not_found',
	'media_zip_not_found',
	'metre_fields_needed',
	'no_email_for_test',
	'option_base_value_needed',
	'option_base_value_not_chosen',
	'option_starts_elsewhere',
	'option_two_base_values',
	'option_values_needed',
	'parcel_change_needed',
	'parcel_pieces_needed',
	'phone_number_is_invalid',
	'picked_blog_category_not_found',
	'picked_blog_tag_not_found',
	'picked_category_not_found',
	'picked_picture_not_found',
	'picked_price_method_not_found',
	'picked_product_not_found',
	'play_store_address_wrong',
	'price_method_base_unknown',
	'price_method_code_taken',
	'price_method_in_use',
	'price_method_input_unknown',
	'price_method_not_found',
	'price_whole_rupees',
	'product_discontinued',
	'product_draft_not_found',
	'product_draft_too_large',
	'product_free_with_itself',
	'product_not_found',
	'product_use_go_live',
	'product_value_missing',
	'published_sku_kept',
	'question_not_found',
	'redirect_target_needed',
	'redirect_would_loop',
	'replacement_address_wrong',
	'replacement_not_live',
	'review_not_found',
	'role_not_found',
	'role_not_held',
	'rule_set_not_found',
	'sale_has_ended',
	'sale_not_running',
	'search_word_not_found',
	'selling_above_mrp',
	'set_inside_a_set',
	'set_inside_itself',
	'share_link_not_found',
	'social_address_wrong',
	'sold_by_fixed',
	'storage_by_super_admin_only',
	'store_closes_before_opening',
	'store_hours_needed',
	'store_list_changed',
	'store_map_link_wrong',
	'store_not_found',
	'store_phone_wrong',
	'store_pin_code_wrong',
	'store_time_wrong',
	'user_not_found',
	'variant_not_found',
	'variant_sku_twice',
	'web_address_needs_english',
	'web_address_shape',
	'web_address_taken',
]);

/** One part of a form a refusal names: the steps of its path (`addresses`, `1`, `postalCode`), why, and what the words need. */
export interface RefusedPart {
	path: readonly string[];
	code: string;
	params: Readonly<Record<string, string | number>>;
}

/** Every part a refusal names, in its order. A request check of `packages/contracts` sends its code as the message. */
export function refusedParts(error: unknown): RefusedPart[] {
	interface Issue extends Partial<Omit<RefusedPart, 'path'>> {
		path?: unknown;
		message?: string;
	}
	const body = (error as { error?: { error?: { issues?: Issue[] } } } | null)?.error?.error;
	return (body?.issues ?? []).map(({ path, code, message = '', params = {} }) => ({
		path: Array.isArray(path) ? path.map(String) : [],
		code: code ?? message,
		params,
	}));
}

/** The field or part of the form a refusal names: the first step of its first issue's path; empty when it names none. */
export const refusedField = (error: unknown): string => refusedParts(error)[0]?.path[0] ?? '';

/**
 * A form made from an older copy of its record (API `refuseOlderCopy`), which names the field the copy travels in. The
 * pages that send a `revision` number have words of their own for it: an event, for one, also changes when it starts.
 */
const namesItsCopy = (error: unknown): boolean => refusedField(error) === 'expectedUpdatedAt';

/** The word key of a refusal every page says the same way, by the code of its first issue; null for any other failure. */
export function saidRefusalKey(error: unknown): string | null {
	const [issue] = apiIssues(error);
	if (issue?.code === 'stale_revision' && namesItsCopy(error)) return 'ship_err_stale_revision';
	const code = [issue?.code, issue?.message].find((text) => text !== undefined && SAID_REFUSALS.has(text));
	return code ? `refused_${code}` : null;
}
