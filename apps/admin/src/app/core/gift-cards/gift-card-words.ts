import { dayMonth } from './season-words';

import type {
	AdminGiftCardRow,
	GiftCard,
	GiftCardEntry,
	GiftCardLot,
	GiftCardLotWhy,
	GiftCardOccasionKind,
} from '@saha-textile/contracts';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** An occasion's season in words, kept in its own file (see there). */
export { dayMonth, seasonText } from './season-words';

/** The art's size and shape (the contracts' numbers, repeated here: this app takes only types from that package). */
export const ART_WIDTH = 2048;
export const ART_HEIGHT = 1292;
export const ART_MAX_BYTES = 10 * 1024 * 1024;

export const OCCASION_KINDS: readonly GiftCardOccasionKind[] = ['festival', 'life_event', 'any_time'];

/** The chip a row shows: "expiring soon" for an active card with a lot ending within 30 days. */
export function statusKey(row: Pick<AdminGiftCardRow, 'status' | 'expiringSoon'>): string {
	return `gc_status_${row.status === 'active' && row.expiringSoon ? 'expiring_soon' : row.status}`;
}

/** The chip's colour, from the theme's own status pills. */
export function statusClass(row: Pick<AdminGiftCardRow, 'status' | 'expiringSoon'>): string {
	if (row.status === 'active') return row.expiringSoon ? 'status-pending' : 'status-success';
	if (row.status === 'blocked' || row.status === 'refunded') return 'status-danger';
	return 'status-awaiting_for_approval';
}

/** "Why that date", in words: the card's validity, the refund's 90 days, the card's own later date, once only. */
export function whyText(why: GiftCardLotWhy, t: Translate): string {
	switch (why.rule) {
		case 'validity':
			return t('gc_why_validity', { months: why.months });
		case 'grace':
			return t('gc_why_grace', { days: why.days, date: dayMonth(why.cardExpiresOn) });
		case 'card_date':
			return t('gc_why_card_date', { date: dayMonth(why.cardExpiresOn) });
		case 'once':
			return t('gc_why_once', { date: dayMonth(why.lotExpiresOn) });
		case 'returned':
			return t('gc_why_returned', { date: dayMonth(why.lotExpiresOn) });
		default:
			return t('gc_why_promotional');
	}
}

/** A lot's name on the card's page: "Loaded", "Refund · SO/26-27/000142" or "Promotional". */
export function lotLabel(lot: Pick<GiftCardLot, 'kind' | 'source'>, t: Translate): string {
	if (lot.kind === 'refund') return t('gc_lot_refund', { order: lot.source.orderNumber ?? '' });
	return t(`gc_lot_${lot.kind}`);
}

/** "What happened" on a card's statement, as staff read it. */
export function entryText(
	entry: Pick<GiftCardEntry, 'kind' | 'orderNumber' | 'party' | 'document' | 'note' | 'notTakenINR'>,
	card: Pick<GiftCard, 'heldBy'>,
	t: Translate,
): string {
	const order = entry.orderNumber ?? '';
	switch (entry.kind) {
		case 'sold':
			return t('gc_entry_sold', { name: entry.party ?? '' });
		case 'added':
			return t('gc_entry_added', { name: card.heldBy?.name ?? '' });
		case 'spent':
			return t('gc_entry_spent', { order });
		case 'spend_returned':
			return t('gc_entry_returned', { order });
		case 'refund':
			return entry.document?.type === 'creditNote'
				? t('gc_entry_refund_note', { number: entry.document.number ?? '' })
				: t('gc_entry_refund_voucher', { number: entry.document?.number ?? '' });
		case 'expired':
			return t('gc_entry_expired');
		case 'blocked':
			return t('gc_entry_blocked', { reason: entry.note });
		case 'promo_issued':
			return t('gc_entry_promo', { reason: entry.note });
		// B7-ED5: a credit note's refund reversed, or the note undone, took its new lot back off the card, or what was left.
		case 'refund_undone': {
			const number = entry.document?.number ?? '';
			return entry.notTakenINR
				? t('gc_entry_refund_undone_part', { number, amount: tableAmount(entry.notTakenINR) })
				: t('gc_entry_refund_undone', { number });
		}
		default:
			return t('gc_entry_refunded_to_buyer');
	}
}

const TWO_PLACES = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** An amount in a table, as the pictures write it: "5,000.00", "4,82,500.00". */
export const tableAmount = (value: number): string => TWO_PLACES.format(value);

/** "+1,200.00", "−3,000.00", or a dash for a move with no money. */
export function signedAmount(amount: number, format: (value: number) => string): string {
	if (amount === 0) return '—';
	return `${amount < 0 ? '−' : '+'}${format(Math.abs(amount))}`;
}

/** A name as a file name writes it: "Durga Puja" → "durga-puja". */
export function slugOf(name: string): string {
	return name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
}

/**
 * An occasion's name as a design file names it (owner, 11 Dec 2026): apostrophes and anything in brackets left out, so
 * "Mother's Day" is mothers-day and "Holi (Dol)" is holi.
 */
export function fileSlugOf(name: string): string {
	return slugOf(name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').replace(/['’‘`]/g, ''));
}

/** Does a bulk file's occasion part name this occasion? By its file name ("mothers-day"), or its plain slug. */
export function fileNamesOccasion(name: string, fileOccasion: string): boolean {
	return fileSlugOf(name) === fileOccasion || slugOf(name) === fileOccasion;
}

/**
 * "Add designs in bulk" files a picture by its name: `saha-textile-gift-card-01-durga-puja-2.png` is the second design
 * of the occasion whose English name reads "durga-puja". Null for a name that doesn't follow it.
 */
export function bulkName(file: string): { occasion: string; order: number } | null {
	const match = /^saha-textile-gift-card-\d+-([a-z0-9-]+?)-(\d+)\.(png|jpe?g)$/i.exec(file.trim());
	return match ? { occasion: (match[1] as string).toLowerCase(), order: Number(match[2]) } : null;
}

/** What a chosen picture is, read in the browser. */
export interface ArtFacts {
	width: number;
	height: number;
	bytes: number;
	type: string;
}

/** The checks run the moment a file is chosen (brief "Designs" step 3), each passed or failed with its figures. */
export interface ArtChecks {
	size: boolean;
	kind: boolean;
	ok: boolean;
}

export function checkArt(facts: ArtFacts): ArtChecks {
	const kind = (facts.type === 'image/png' || facts.type === 'image/jpeg') && facts.bytes <= ART_MAX_BYTES;
	const shape = Math.abs(facts.width / facts.height / (ART_WIDTH / ART_HEIGHT) - 1) <= 0.01;
	const size = shape && facts.width >= ART_WIDTH;
	return { size, kind, ok: size && kind };
}

/** Relative luminance (WCAG) of an sRGB colour given as 0–255 channels. */
export function luminance(r: number, g: number, b: number): number {
	const channel = (value: number) => {
		const c = value / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** The contrast ratio of two luminances (1 to 21). */
export function contrastRatio(a: number, b: number): number {
	const [light, dark] = a > b ? [a, b] : [b, a];
	return (light + 0.05) / (dark + 0.05);
}

/** The card's text colours: light words over dark art, dark words over light art. */
export const TEXT_LUMINANCE = { light: luminance(255, 248, 238), dark: luminance(43, 43, 43) } as const;

/**
 * The left half's calm and the text's contrast, from its pixels (RGBA): the mean luminance, how much it varies, the
 * text colour suggested (the one that reads better) and the contrast the chosen colour gets. Calm: a spread under 0.18.
 */
export function leftSide(
	pixels: Uint8ClampedArray,
	tone: 'light' | 'dark',
): { calm: boolean; suggested: 'light' | 'dark'; contrast: number } {
	let sum = 0;
	let squares = 0;
	const count = Math.max(1, pixels.length / 4);
	for (let i = 0; i < pixels.length; i += 4) {
		const l = luminance(pixels[i] as number, pixels[i + 1] as number, pixels[i + 2] as number);
		sum += l;
		squares += l * l;
	}
	const mean = sum / count;
	const spread = Math.sqrt(Math.max(0, squares / count - mean * mean));
	const light = contrastRatio(TEXT_LUMINANCE.light, mean);
	const dark = contrastRatio(TEXT_LUMINANCE.dark, mean);
	return {
		calm: spread < 0.18,
		suggested: light >= dark ? 'light' : 'dark',
		contrast: Math.round((tone === 'light' ? light : dark) * 10) / 10,
	};
}
