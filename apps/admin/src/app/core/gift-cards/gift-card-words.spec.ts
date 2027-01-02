import { describe, expect, it } from 'vitest';

import {
	ART_HEIGHT,
	ART_WIDTH,
	bulkName,
	checkArt,
	contrastRatio,
	dayMonth,
	entryText,
	fileNamesOccasion,
	fileSlugOf,
	leftSide,
	lotLabel,
	luminance,
	seasonText,
	signedAmount,
	slugOf,
	statusClass,
	statusKey,
	tableAmount,
	whyText,
} from './gift-card-words';

import type { GiftCardEntry } from '@saha-textile/contracts';

/** Gift cards (brief approved 7 Dec 2026): the words staff read on the list, a card's page and its lots. */

const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);

describe('gift card words', () => {
	it('writes days the Indian way, with or without the year', () => {
		expect(dayMonth('2026-09-15')).toBe('15 Sept');
		expect(dayMonth('2027-01-10', true)).toBe('10 Jan 2027');
	});

	it('says an occasion’s season: all year, every year, or once', () => {
		expect(seasonText(null, t)).toBe('gc_season_all_year');
		expect(seasonText({ from: '2026-09-15', to: '2026-10-25', everyYear: true }, t)).toBe(
			'gc_season_every_year {"from":"15 Sept","to":"25 Oct"}',
		);
		expect(seasonText({ from: '2026-09-15', to: '2026-10-25', everyYear: false }, t)).toBe(
			'gc_season_once {"from":"15 Sept","to":"25 Oct 2026"}',
		);
	});

	it('names and colours each status, expiring soon among the active', () => {
		expect(statusKey({ status: 'active', expiringSoon: true })).toBe('gc_status_expiring_soon');
		expect(statusKey({ status: 'active', expiringSoon: false })).toBe('gc_status_active');
		expect(statusKey({ status: 'used_up', expiringSoon: true })).toBe('gc_status_used_up');
		expect(statusClass({ status: 'active', expiringSoon: true })).toBe('status-pending');
		expect(statusClass({ status: 'active', expiringSoon: false })).toBe('status-success');
		expect(statusClass({ status: 'blocked', expiringSoon: false })).toBe('status-danger');
		expect(statusClass({ status: 'refunded', expiringSoon: false })).toBe('status-danger');
		expect(statusClass({ status: 'not_added', expiringSoon: false })).toBe('status-awaiting_for_approval');
	});

	it('says why each lot carries its date', () => {
		expect(whyText({ rule: 'validity', months: 12 }, t)).toBe('gc_why_validity {"months":12}');
		expect(whyText({ rule: 'grace', days: 90, cardExpiresOn: '2027-01-10' }, t)).toBe(
			'gc_why_grace {"days":90,"date":"10 Jan"}',
		);
		expect(whyText({ rule: 'card_date', cardExpiresOn: '2027-01-10' }, t)).toBe(
			'gc_why_card_date {"date":"10 Jan"}',
		);
		expect(whyText({ rule: 'once', lotExpiresOn: '2027-04-05' }, t)).toBe('gc_why_once {"date":"5 Apr"}');
		expect(whyText({ rule: 'returned', lotExpiresOn: '2027-04-05' }, t)).toBe('gc_why_returned {"date":"5 Apr"}');
		expect(whyText({ rule: 'promotional' }, t)).toBe('gc_why_promotional');
	});

	it('names a lot by its kind, a refund with its order', () => {
		expect(lotLabel({ kind: 'refund', source: { orderNumber: 'SO/26-27/000142' } } as never, t)).toBe(
			'gc_lot_refund {"order":"SO/26-27/000142"}',
		);
		expect(lotLabel({ kind: 'refund', source: {} } as never, t)).toBe('gc_lot_refund {"order":""}');
		expect(lotLabel({ kind: 'loaded', source: {} } as never, t)).toBe('gc_lot_loaded');
	});

	it('says what happened on each statement row', () => {
		type Entry = Pick<GiftCardEntry, 'kind' | 'orderNumber' | 'party' | 'document' | 'note' | 'notTakenINR'>;
		const entry = (kind: GiftCardEntry['kind'], more: Partial<Entry> = {}): Entry =>
			({ kind, orderNumber: null, party: null, document: null, note: '', ...more }) as Entry;
		const held = { heldBy: { customerId: 'c', name: 'Priya Sharma' } };
		expect(entryText(entry('sold', { party: 'Ananya Das' }), held, t)).toBe('gc_entry_sold {"name":"Ananya Das"}');
		expect(entryText(entry('sold'), held, t)).toBe('gc_entry_sold {"name":""}');
		expect(entryText(entry('added'), held, t)).toBe('gc_entry_added {"name":"Priya Sharma"}');
		expect(entryText(entry('added'), { heldBy: null }, t)).toBe('gc_entry_added {"name":""}');
		expect(entryText(entry('spent', { orderNumber: 'SO/1' }), held, t)).toBe('gc_entry_spent {"order":"SO/1"}');
		expect(entryText(entry('spend_returned'), held, t)).toBe('gc_entry_returned {"order":""}');
		expect(
			entryText(entry('refund', { document: { type: 'creditNote', id: 'n', number: 'CN/1' } } as never), held, t),
		).toBe('gc_entry_refund_note {"number":"CN/1"}');
		expect(
			entryText(entry('refund', { document: { type: 'creditNote', id: 'n', number: null } } as never), held, t),
		).toBe('gc_entry_refund_note {"number":""}');
		expect(
			entryText(
				entry('refund', { document: { type: 'refundVoucher', id: 'v', number: 'RF/1' } } as never),
				held,
				t,
			),
		).toBe('gc_entry_refund_voucher {"number":"RF/1"}');
		expect(
			entryText(
				entry('refund', { document: { type: 'refundVoucher', id: 'v', number: null } } as never),
				held,
				t,
			),
		).toBe('gc_entry_refund_voucher {"number":""}');
		expect(entryText(entry('refund'), held, t)).toBe('gc_entry_refund_voucher {"number":""}');
		expect(entryText(entry('expired'), held, t)).toBe('gc_entry_expired');
		expect(entryText(entry('blocked', { note: 'Lost' }), held, t)).toBe('gc_entry_blocked {"reason":"Lost"}');
		expect(entryText(entry('promo_issued', { note: 'Puja' }), held, t)).toBe('gc_entry_promo {"reason":"Puja"}');
		expect(entryText(entry('refunded_to_buyer'), held, t)).toBe('gc_entry_refunded_to_buyer');
		// B7-ED5: a credit note's refund reversed took its new lot back.
		expect(
			entryText(
				entry('refund_undone', { document: { type: 'creditNote', id: 'cn_1', number: 'CN/1' } }),
				held,
				t,
			),
		).toBe('gc_entry_refund_undone {"number":"CN/1"}');
		expect(entryText(entry('refund_undone'), held, t)).toBe('gc_entry_refund_undone {"number":""}');
		// A debit note took back what was still on the card, and says how much was no longer there.
		expect(entryText(entry('refund_undone', { notTakenINR: 1_200 }), held, t)).toBe(
			'gc_entry_refund_undone_part {"number":"","amount":"1,200.00"}',
		);
	});

	it('writes table amounts with two places, the Indian way', () => {
		expect(tableAmount(482500)).toBe('4,82,500.00');
		expect(tableAmount(0.5)).toBe('0.50');
	});

	it('signs a move, and dashes one with no money', () => {
		const format = (value: number) => value.toFixed(2);
		expect(signedAmount(1200, format)).toBe('+1200.00');
		expect(signedAmount(-3000, format)).toBe('−3000.00');
		expect(signedAmount(0, format)).toBe('—');
	});

	it('reads a bulk file name into its occasion and place', () => {
		expect(slugOf('Durga Puja')).toBe('durga-puja');
		expect(slugOf('  Poila Boishakh! ')).toBe('poila-boishakh');
		expect(bulkName('saha-textile-gift-card-01-durga-puja-2.png')).toEqual({ occasion: 'durga-puja', order: 2 });
		expect(bulkName('Saha-Textile-Gift-Card-7-BIRTHDAY-1.JPG')).toEqual({ occasion: 'birthday', order: 1 });
		expect(bulkName('durga.png')).toBeNull();
	});

	it('checks a picture’s size, shape and kind', () => {
		const ok = { width: ART_WIDTH, height: ART_HEIGHT, bytes: 3_900_000, type: 'image/png' };
		expect(checkArt(ok)).toEqual({ size: true, kind: true, ok: true });
		expect(checkArt({ ...ok, width: 4096, height: 2584, type: 'image/jpeg' }).ok).toBe(true);
		expect(checkArt({ ...ok, width: 1600, height: 1200 })).toEqual({ size: false, kind: true, ok: false });
		expect(checkArt({ ...ok, width: 1024, height: 646 }).size).toBe(false);
		expect(checkArt({ ...ok, type: 'image/webp' })).toEqual({ size: true, kind: false, ok: false });
		expect(checkArt({ ...ok, bytes: 11 * 1024 * 1024 }).kind).toBe(false);
	});

	it('measures light and contrast the WCAG way', () => {
		expect(luminance(255, 255, 255)).toBeCloseTo(1);
		expect(luminance(0, 0, 0)).toBe(0);
		expect(luminance(5, 5, 5)).toBeCloseTo(0.0015, 4);
		expect(contrastRatio(1, 0)).toBeCloseTo(21);
		expect(contrastRatio(0, 1)).toBeCloseTo(21);
	});

	it('finds a calm left side and the text colour that reads on it', () => {
		const flat = (r: number, g: number, b: number, count = 16) =>
			new Uint8ClampedArray(Array.from({ length: count }, () => [r, g, b, 255]).flat());
		const dark = leftSide(flat(110, 20, 24), 'light');
		expect(dark.calm).toBe(true);
		expect(dark.suggested).toBe('light');
		expect(dark.contrast).toBeGreaterThan(7);
		const light = leftSide(flat(250, 240, 220), 'light');
		expect(light.suggested).toBe('dark');
		expect(leftSide(flat(250, 240, 220), 'dark').contrast).toBeGreaterThan(light.contrast);
		const busy = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
		expect(leftSide(busy, 'dark').calm).toBe(false);
		expect(leftSide(new Uint8ClampedArray(), 'dark').calm).toBe(true);
	});
});

describe('an occasion as a design file names it (owner, 11 Dec 2026)', () => {
	it('leaves out apostrophes and anything in brackets', () => {
		expect(fileSlugOf("Mother's Day")).toBe('mothers-day');
		expect(fileSlugOf('Mother’s Day')).toBe('mothers-day');
		expect(fileSlugOf('Holi (Dol)')).toBe('holi');
		expect(fileSlugOf('Baby shower (Saadh)')).toBe('baby-shower');
		expect(fileSlugOf('Eid [ul-Fitr]')).toBe('eid');
		expect(fileSlugOf('Durga Puja')).toBe('durga-puja');
	});

	it('matches a file’s occasion by that name or by the plain slug', () => {
		expect(fileNamesOccasion("Mother's Day", 'mothers-day')).toBe(true);
		expect(fileNamesOccasion('Holi (Dol)', 'holi')).toBe(true);
		expect(fileNamesOccasion('Holi (Dol)', 'holi-dol')).toBe(true);
		expect(fileNamesOccasion('Holi (Dol)', 'dol')).toBe(false);
	});
});
