import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { describe, expect, it } from 'vitest';

import { ErrorService } from '@data-access/services/error.service';

import { refusalWords } from './books-refusal';
import {
	DOCUMENT_FORMATS_PAGES,
	IMAGE_PROFILE_PAGES,
	INSIGHTS_PAGES,
	LOCATIONS_PAGES,
	MAILBOXES_PAGES,
	MEDIA_PAGES,
	PAGE_BUILDER_PAGES,
	PAPER_BOOK_PAGES,
	REPORTS_PAGES,
	type RefusingPages,
	SETUP_NAMED,
	SETUP_PAGES,
	pageCallWords,
	pageProblem,
	pageWords,
} from './page-refusals';
import { refusedStep, said } from './refused-screen.testing';

/** A refused step on a page of a group that has its words here is said in the reader's language. */

const admin = (lang: 'en' | 'bn') => ({
	translate: (key: string, params?: Record<string, unknown>) => said(lang, key, params),
	getActiveLang: () => lang,
});
const page = (lang: 'en' | 'bn', error: unknown) => pageProblem(error, admin(lang) as never, SETUP_PAGES);

/** What the services send, and how both languages say it. */
const SAID: [error: ReturnType<typeof refusedStep>, en: string, bn: string][] = [
	[
		refusedStep('zone_in_use', { businesses: 3 }),
		'3 business(es) use this zone. Give them another zone first, then delete it.',
		'3টি ব্যবসা এই জোনে আছে। আগে তাদের অন্য জোন দিন, তারপর মুছুন।',
	],
	[
		refusedStep('zone_rule_problems', { rule: 'r1', problem: 'value_missing', mistakes: 2 }),
		'The rules have mistakes (2), each marked on its rule. Put them right, then try again.',
		'নিয়মে 2টা ভুল আছে, প্রতিটা তার নিয়মে দাগ দেওয়া আছে। ঠিক করে আবার চেষ্টা করুন।',
	],
	[
		refusedStep('coupon_code_taken', { code: 'WEDDING10' }),
		'Another coupon already has the code WEDDING10. Choose another.',
		'WEDDING10 কোডটা আর একটা কুপনে আছে। অন্য কোড দিন।',
	],
	[
		refusedStep('supplier_has_documents', { business: 'Roy Textiles' }),
		'Roy Textiles has purchase papers, so it stays marked “Sells to us”. Mark it inactive instead.',
		'Roy Textiles-এর ক্রয়ের কাগজ আছে, তাই “আমাদের কাছে বিক্রি করে” চালুই থাকবে। তার বদলে চালু নেই করে দিন।',
	],
];

/** The codes said without a value, each as its service sends it. */
const PLAIN = [
	'business_not_found',
	'coupon_not_found',
	'cost_permission_needed',
	'document_missing',
	'document_not_printable',
	'not_a_customer',
	'paypal_cancel_charge_super_admin_only',
	'product_variant_missing',
	'revision_required',
	'use_bulk_delete',
	'zone_assign_forbidden',
	'zone_not_found',
	'zone_system',
	'zone_unknown',
];

describe.each(['en', 'bn'] as const)('why a step on the order set-up pages was refused, in %s', (lang) => {
	it('says it with its figures and names', () => {
		expect(SAID.map(([error]) => page(lang, error))).toEqual(SAID.map(([, en, bn]) => (lang === 'en' ? en : bn)));
		const code = { code: 'WHOLESALE' };
		expect(page(lang, refusedStep('zone_code_taken', code))).toBe(
			said(lang, 'setup_problem_zone_code_taken', code),
		);
	});

	it('says every other code of these services, those another screen worded first in its words', () => {
		for (const code of PLAIN) {
			const words = page(lang, refusedStep(code));
			expect([code, words]).toEqual([code, said(lang, `setup_problem_${code}`)]);
			expect(words).not.toMatch(/setup_problem_|\{\{/);
		}
		for (const [code, key] of Object.entries(SETUP_NAMED)) {
			const words = page(lang, refusedStep(code, { country: 'France' }));
			expect([code, words]).toEqual([code, said(lang, key, { country: 'France' })]);
			expect(words).not.toBe(key);
		}
	});

	it('says the place guard’s, the books’ and, for a business that sells to us, the purchases’', () => {
		expect(page(lang, refusedStep('location_out_of_scope'))).toBe(
			said(lang, 'location_problem_location_out_of_scope'),
		);
		expect(page(lang, refusedStep('voucher_problem:period_locked', {}, 'voucher_problem:period_locked'))).toBe(
			said(lang, 'accounts_problem_period_locked'),
		);
		expect(page(lang, refusedStep('gstin_invalid'))).toBe(said(lang, 'pur_problem_gstin_invalid'));
	});

	it('shows the API’s sentence for a code it doesn’t know, and says that it didn’t work when there is none', () => {
		expect(page(lang, refusedStep('brand_new_code'))).toBe('In English');
		expect(page(lang, refusedStep('brand_new_code', {}, 'brand_new_code'))).toBe(said(lang, 'ord_action_failed'));
		expect(page(lang, { status: 0 })).toBe(said(lang, 'ord_action_failed'));
		expect(pageWords({ status: 0 }, admin(lang) as never, SETUP_PAGES)).toBeNull();
	});

	it('is said by the general notice for the calls to these pages only', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: admin(lang) }] });
		const service = TestBed.inject(ErrorService);
		const notice = (path: string, error: object) =>
			service.getClientErrorMessage({ ...error, url: `/api/v1/admin/${path}` });
		for (const [path, code] of [
			['zones', 'zone_unknown'],
			['zones/zone_1', 'zone_not_found'],
			['coupons?page=1', 'cost_permission_needed'],
			['coupons/cpn_1', 'coupon_not_found'],
			['order-settings', 'paypal_cancel_charge_super_admin_only'],
			['businesses/biz_1', 'business_not_found'],
			['businesses/biz_1/documents/rcpt_1/pdf', 'document_missing'],
			['businesses/biz_1/balances', 'business_not_found'],
		] as const)
			expect([path, notice(path, refusedStep(code))]).toEqual([path, said(lang, `setup_problem_${code}`)]);
		expect(notice('businesses/biz_1/receipts', refusedStep('business_not_found'))).toBe('In English');
		// A number refused while a document is posted: said on whatever page posts it.
		expect(
			notice('expense-bills/eb_1/post', refusedStep('number_already_issued', { number: 'TI/26-27/000014' })),
		).toBe(said(lang, 'doc_numbering_err_number_already_issued', { number: 'TI/26-27/000014' }));
		expect(pageCallWords(null, admin(lang) as never)).toBeNull();
	});
});

/** The other groups: where their services answer, their words' prefix, and each code they send with what it carries. */
const GROUPS: [pages: RefusingPages, address: string, codes: Record<string, Record<string, string | number>>][] = [
	[
		INSIGHTS_PAGES,
		'insights/boards/b1',
		{
			insights_closed: {},
			insights_tab_closed: {},
			insights_cost_permission_needed: {},
			insights_accounts_permission_needed: {},
			unknown_season: {},
			insights_condition_field: {},
			insights_condition_test: {},
			insights_not_yours: {},
			insights_note_gone: {},
			insights_chart_gone: {},
			insights_board_gone: {},
		},
	],
	[
		PAPER_BOOK_PAGES,
		'paper-books/pb_1/leaves/42/cancel',
		{
			administrator_only: {},
			shop_without_gstin: {},
			too_long_for_gst: { number: 'HATIBAGAN-B/00001', length: 17, max: 16 },
			last_before_first: {},
			starts_at_zero: {},
			last_leaf_zeros: { last: '0100' },
			prefix_used: { prefix: 'TI' },
			prefix_too_close: { prefix: 'HB/' },
			prefix_shape: {},
			leaf_digits: {},
			numbers_fixed: {},
			gstin_fixed: {},
			leaf_outside_book: { first: 'HB/0001', last: 'HB/0100' },
			leaf_cancelled: { number: 'HB/0042' },
			leaf_used: { number: 'HB/0042', order: 'ST-2612-100042' },
		},
	],
	[
		LOCATIONS_PAGES,
		'locations/loc_1/active',
		{
			address_needed: {},
			gst_registration_unknown: {},
			gstin_other_state: {},
			kind_needed: {},
			office_holds_no_stock: {},
			shift_in_use: { shift: 'Evening', people: 'Priya, Rahul' },
			short_code_taken: {},
			stores_page_needs_store: {},
			used_cannot_stop_holding_stock: {},
		},
	],
	[
		PAGE_BUILDER_PAGES,
		'page-builder/layouts/lay_1/go-live',
		{
			page_unknown: {},
			layout_not_found: {},
			layout_template_not_found: {},
			layout_draft_missing: {},
			layout_revision_not_found: {},
			layout_moved_on: { savedBy: 'Bina Das', savedAt: '2026-11-24T10:00:00.000Z' },
			layout_locked: { holderName: 'Ravi' },
			saved_block_not_found: {},
			block_in_use: { linkedUses: 2 },
			preview_bundle_not_found: {},
			go_live_not_waiting: {},
			switch_not_found: {},
			nothing_to_put_back: {},
			put_back_changed: {},
			page_draft_not_allowed: {},
			page_go_live_not_allowed: {},
			safe_mode_super_admin_only: {},
			page_review_not_yours: {},
			import_other_page: {},
			stale_revision: {},
		},
	],
	[
		REPORTS_PAGES,
		'accounts/reports/statements/profitLoss/pdf',
		{ report_audit_not_allowed: {}, report_period_backwards: {}, statement_not_installed: {} },
	],
	[
		DOCUMENT_FORMATS_PAGES,
		'document-formats/dfm_1',
		{
			document_format_already_off: {},
			document_format_delete_active: {},
			document_format_delete_only_format: {},
			document_format_delete_seeded: {},
			document_format_missing: {},
			document_format_output_unknown: {},
			document_signature_not_found: {},
			document_signature_not_png: {},
			document_signature_too_big: {},
			document_signature_wrong_size: {},
			documents_unavailable: {},
		},
	],
	[
		MAILBOXES_PAGES,
		'mailboxes/mbx_1/access',
		{
			mailbox_not_found: {},
			mailbox_not_connected: {},
			nothing_to_withdraw: {},
			super_admin_only: {},
			unknown_admin_users: { count: 2 },
		},
	],
	[
		MAILBOXES_PAGES,
		'inbox/mbx_1/threads/t1',
		{
			attachment_gone: {},
			attachments_too_large: { limitMB: 25 },
			conversation_moved_on: {},
			forwarded_message_gone: {},
			gmail_busy: {},
			gmail_refused: {},
			label_gone: {},
			label_name_slashes: {},
			mailbox_address_not_found: {},
			stale_revision: {},
			mailbox_right_missing_bin: {},
			mailbox_right_missing_delete_forever: {},
			mailbox_right_missing_labels: {},
			mailbox_right_missing_organise: {},
			mailbox_right_missing_read: {},
			mailbox_right_missing_send: {},
			queued_message_not_found: {},
			saved_reply_gone: {},
		},
	],
	[
		IMAGE_PROFILE_PAGES,
		'media/profiles/hero_16x9',
		{
			built_in: {},
			built_in_name: {},
			fill_for_icons_only: {},
			in_use: {},
			keep_shape_fills: {},
			too_large: {},
			unknown_family: {},
		},
	],
	[
		MEDIA_PAGES,
		'media/library/files/med_1/versions',
		{
			alt_missing: { languages: 'বাংলা' },
			bad_character: {},
			bad_name: {},
			banner_image_not_ready: {},
			below_minimum: { px: 1600 },
			cut_is_a_cut: {},
			cut_no_original: {},
			cut_no_photo: {},
			cut_not_a_photo: {},
			cut_not_square: {},
			cut_outside_photo: {},
			cut_too_small: {},
			date_in_past: {},
			empty: {},
			file_in_trash: {},
			fill_not_offered: {},
			focal_waits: {},
			in_use: { count: 3 },
			into_itself: {},
			last_version: {},
			link_stopped: {},
			no_original: {},
			no_versions: {},
			not_a_photo: {},
			not_a_plain_file: {},
			not_a_youtube_video: {},
			not_cancellable: {},
			not_in_trash: {},
			not_uploading: {},
			nothing_to_undo: {},
			password_for_admins: {},
			photo_needs_profiles: {},
			photo_type_waits: { types: 'JPEG, PNG' },
			profile_not_chosen: {},
			profile_off: {},
			profile_unknown: {},
			public_file: {},
			replacing: {},
			reserved: {},
			storage_needs_approval: {},
			storage_refused: {},
			target_in_trash: {},
			too_large: { mb: 100 },
			too_long: { max: 120 },
			too_many_pixels: { px: 1600, mp: 50 },
			type_not_accepted: { types: 'JPEG, PNG' },
			unknown_target: {},
			version_in_use: {},
			version_making: {},
			version_twice: {},
			version_unknown: {},
			versions_making: {},
			versions_refused: { count: 3 },
			video_not_found: {},
		},
	],
	[MEDIA_PAGES, 'content-blocks', { alt_missing: { languages: 'English, বাংলা' }, banner_image_not_ready: {} }],
	[MEDIA_PAGES, 'youtube/validate', { not_a_youtube_video: {}, video_not_found: {} }],
];

describe.each(['en', 'bn'] as const)('why a step was refused on the other pages, in %s', (lang) => {
	it.each(GROUPS)(
		'says every code its services send, on the page and in the general notice',
		(pages, address, codes) => {
			TestBed.resetTestingModule();
			TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: admin(lang) }] });
			const service = TestBed.inject(ErrorService);
			for (const [code, params] of Object.entries(codes)) {
				const error = refusedStep(code, params);
				const words = pageProblem(error, admin(lang) as never, pages);
				expect([code, words]).toEqual([code, said(lang, `${pages.prefix}${code}`, params)]);
				expect(words).not.toMatch(/_problem_|_refused_|\{\{/);
				expect(service.getClientErrorMessage({ ...error, url: `/api/v1/admin/${address}` } as never)).toBe(
					words,
				);
			}
			for (const [code, key] of Object.entries(pages.named)) {
				const words = pageProblem(refusedStep(code), admin(lang) as never, pages);
				expect([code, words]).toEqual([code, said(lang, key)]);
				expect(words).not.toBe(key);
			}
			expect(pageProblem({ status: 0 }, admin(lang) as never, pages)).toBe(said(lang, pages.failed));
		},
	);

	it('says that a record isn’t there, or is at a location of others, where a page has no words of its own for it', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({ providers: [{ provide: TranslocoService, useValue: admin(lang) }] });
		const gone = refusedStep('gov_correction_not_found', {}, 'gov_correction_not_found');
		const words = said(lang, 'location_problem_not_found');
		const notice = TestBed.inject(ErrorService).getClientErrorMessage(gone);
		expect([notice, pageProblem(gone, admin(lang) as never, INSIGHTS_PAGES)]).toEqual([words, words]);
		const say = (key: string, params?: Record<string, string>) => said(lang, key, params);
		expect(refusalWords(gone, 'none_', say).key).toBe('location_problem_not_found');
		// Asked with no words to fall back on, it leaves the answer to the next prefix.
		expect(refusalWords(gone, 'none_', say, { failed: '' }).key).toBe('');
	});
});
