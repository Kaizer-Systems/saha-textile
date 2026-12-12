import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { type AreaMark, type AreaSeries, KitArea } from './area';
import { type Beat, KitBeats } from './beats';
import { type HexGroup, KitHex } from './hex';
import { KitIconDirective, iconifySrc } from './ic';
import { Viewport } from './viewport';

/** Status tones of the kit: ok, warning, failed, running (cyan), violet, muted. */
export type Tone = 'g' | 'a' | 'r' | 'c' | 'v' | 'm';

export interface KitChip {
	t: string;
	tone?: Tone;
	/** A chip in a card's heading line can switch what the card shows. */
	run?: () => void;
}
export interface KitButton {
	t: string;
	run: () => void;
	/** The main action: the kit's gradient button. */
	primary?: boolean;
	/** `w` warns (roll back), `d` destroys. */
	tone?: 'w' | 'd';
	disabled?: boolean;
}
export interface KitCell {
	t: string;
	/** Drawn as a status chip in that tone. */
	pill?: Tone;
	/** The chip glows in its tone (R2's proxied DNS records, G-18). */
	glow?: boolean;
	/** Opens a provider's page in a new tab. */
	href?: string;
	/** A button in the cell (round 1's "Open ›"). */
	act?: () => void;
	/** The button's full name for screen readers when its words are short ("staging" → "Tag the environment of web-1"). */
	label?: string;
	/** The cell's check's last results, drawn as heartbeat bars under its words (Uptime's 60 beats, G-07). */
	beats?: Beat[];
}
export interface KitRow {
	id: string;
	cells: KitCell[];
	sel?: boolean;
}
export interface KitEmpty {
	/** One sentence: what is not here. */
	title: string;
	text?: string;
	act?: KitButton;
	icon?: string;
}
export interface KitField {
	label: string;
	value: string;
	set?: (value: string) => void;
	placeholder?: string;
	type?: 'text' | 'password' | 'email' | 'number' | 'select';
	options?: { value: string; label: string }[];
	error?: string;
}
/** One piece inside a card, as the approved generator lays it out. */
export type KitItem =
	| { k: 'note'; t: string }
	| { k: 'kv'; pairs: [string, string][] }
	| {
			k: 'table';
			head: string[];
			rows: KitRow[];
			open?: (row: KitRow) => void;
			/** Said in the table's one row when it has none (as the approved frames draw an empty list). */
			empty?: string;
	  }
	| { k: 'list'; items: string[]; ordered?: boolean }
	| { k: 'log'; text: string }
	| { k: 'field'; field: KitField }
	/** A figure: its label, number and, as in the D2 tiles, an optional line under the number (`.d`). */
	| { k: 'stat'; label: string; value: string; tone?: Tone; sub?: string }
	/** A row of chips that choose something (a route, a window); the chosen one is cyan. */
	| { k: 'chips'; chips: KitChip[] }
	/** The D2 pictures' histogram: a cyan bar per bucket, its height the share of the tallest; labels under it. */
	| { k: 'hist'; values: number[]; titles?: string[]; labels?: string[] }
	/** The container honeycomb (desktop only, as the generator draws it above a table). */
	| { k: 'hex'; groups: HexGroup[] }
	/** The kit's area chart over a span, its first and last times under it. */
	| { k: 'chart'; series: AreaSeries[]; max?: number; from?: string; to?: string; marks?: AreaMark[] };
/** One block of a screen's body. */
export type KitBlock =
	/** A figure: its label, number and, as in the D2 tiles, an optional line under the number (`.d`). */
	| { k: 'stat'; label: string; value: string; tone?: Tone; sub?: string }
	| { k: 'banner'; t: string; tone?: Tone; act?: KitButton }
	/** A provider refused one product for this key (HTTP 403): the permission card. */
	| { k: 'denied'; endpoint: string; act?: KitButton }
	| { k: 'log'; text: string }
	| {
			k: 'card';
			title: string;
			icon?: string;
			chips?: KitChip[];
			items?: KitItem[];
			buttons?: KitButton[];
			/** Nothing here yet: the card shows the kit's empty state instead of its items. */
			empty?: KitEmpty;
			/** Always the full width, even with few items (a card with custom content). */
			wide?: boolean;
	  };
type KitCard = Extract<KitBlock, { k: 'card' }>;

/**
 * The kit tone of one of the console's older status words, as the approved frames were drawn from
 * them: ok and green are green, amber and warn amber, red and errors red, anything else cyan.
 */
export function toneOf(word: string | null | undefined): Tone {
	const w = word ?? '';
	if (/red|danger|err|fail/.test(w)) return 'r';
	if (/amber|warn|yellow/.test(w)) return 'a';
	if (/green|ok|success/.test(w)) return 'g';
	return 'c';
}

/** The icon of a banner tone, as the generator picks it. */
const INFO: [string, string] = ['tabler/info-circle', ''];
const TONE_ICON: Partial<Record<Tone, [string, string]>> = {
	a: ['tabler/alert-triangle', 'a'],
	r: ['tabler/alert-triangle', 'r'],
	g: ['tabler/circle-check', 'g'],
};
const BANNER_EDGE: Record<string, string> = { a: 'rgba(255,181,71,.5)', r: 'rgba(255,79,109,.55)' };

/** A card holds a table with rows, or more than five pieces: it takes the full width. */
export function isBig(card: KitCard): boolean {
	const items = card.items ?? [];
	return !!card.wide || items.some((i) => i.k === 'table' && (i.rows.length > 0 || !!i.empty)) || items.length > 5;
}
/** The desktop rows: small cards two to a row, everything else alone, in order. */
export type DeskRow = { pair: [KitCard, KitCard] } | { one: KitBlock };
export function deskRows(blocks: KitBlock[]): DeskRow[] {
	const rows: DeskRow[] = [];
	let small: KitCard | null = null;
	const flush = () => {
		if (small) rows.push({ one: small });
		small = null;
	};
	for (const b of blocks) {
		if (b.k === 'stat') continue;
		if (b.k !== 'card' || isBig(b)) {
			flush();
			rows.push({ one: b });
		} else if (small) {
			rows.push({ pair: [small, b] });
			small = null;
		} else small = b;
	}
	flush();
	return rows;
}
/** A chip's words: a status chip (any tone but cyan) starts with a dot; a switch chip never does. */
export const chipText = (c: KitChip): string => (c.tone && c.tone !== 'c' && !c.run ? `● ${c.t}` : c.t);
const BAR_COLOUR: Record<string, string> = { g: '#5dffa8', a: '#ffb547', r: '#ff4f6d', c: '#5ed6ff' };
/** One part of a table's status bar: how many rows say this, in its colour. */
export interface BarPart {
	t: string;
	n: number;
	colour: string;
}
/** Above a table whose rows carry two or more statuses: how many of each, as one glowing bar. */
export function toneBar(rows: KitRow[]): { parts: BarPart[]; total: number } | null {
	const pills = rows.map((r) => rowPill(r)).filter((c): c is KitCell => !!c);
	if (pills.length < 2) return null;
	const parts: BarPart[] = [];
	for (const c of pills) {
		const part = parts.find((x) => x.t === c.t);
		if (part) part.n += 1;
		// rowPill only returns cells that have a tone.
		else parts.push({ t: c.t, n: 1, colour: BAR_COLOUR[c.pill as Tone] ?? '#5ed6ff' });
	}
	return { parts, total: pills.length };
}
/** A table row's status on the phone: its first chip after the first cell. */
export const rowPill = (row: KitRow): KitCell | undefined => row.cells.slice(1).find((c) => c.pill);
/** The phone's one-line summary of a table row: the next two cells that are not its status. */
export function rowMeta(row: KitRow): string {
	const pill = rowPill(row);
	// The frames' line under the name: the other cells' words, cut at the end of the line when they overflow.
	return row.cells
		.slice(1)
		.filter((c) => c !== pill && c.t && !c.act && !c.href)
		.map((c) => c.t)
		.join(' · ');
}
/** A row's cells that are buttons: the phone draws them at the row's right. */
export const rowActs = (row: KitRow): KitCell[] => row.cells.filter((c) => !!c.act);
/** A row's heartbeat bars, if a cell carries them: the phone draws them under the row's line. */
export const rowBeats = (row: KitRow): Beat[] | undefined => row.cells.find((c) => c.beats)?.beats;
/** A card's chips that choose something (open / closed and merged): the phone keeps these under the heading. */
export const switchChips = (card: KitCard): KitChip[] => (card.chips ?? []).filter((ch) => !!ch.run);
/** A card has something to show on the phone (cards of only status chips or figures are left out there). */
export function phoneHasBody(card: KitCard): boolean {
	return (
		!!card.empty ||
		!!card.buttons?.length ||
		switchChips(card).length > 0 ||
		(card.items ?? []).some(
			(i) => i.k !== 'stat' && i.k !== 'hex' && !(i.k === 'table' && !i.rows.length && !i.empty),
		)
	);
}
/** Each phone list row comes from a table row, a key and value, or a list line. */
export type PhoneLi =
	| { kind: 'row'; row: KitRow; open?: (row: KitRow) => void }
	| { kind: 'kv'; k: string; v: string }
	| { kind: 'line'; t: string };
/**
 * A screen's own buttons (Check again) in its first card's button row, as the approved frames draw
 * them (the title row repeats the main one); the phone, which has no title row, reaches them there.
 */
export function firstCardButtons(blocks: KitBlock[], buttons: KitButton[]): KitBlock[] {
	const i = blocks.findIndex((b) => b.k === 'card' && !b.empty);
	if (i < 0) return blocks;
	const card = blocks[i] as KitCard;
	return blocks.map((b, n) => (n === i ? { ...card, buttons: [...(card.buttons ?? []), ...buttons] } : b));
}
type KitTable = Extract<KitItem, { k: 'table' }>;
/** Rows a table shows before its "+ N more" line: 10 on a desktop, 5 in the phone app (approved frames). */
export const TABLE_ROWS = { desk: 10, phone: 5 };
/** A table's rows on screen: all once opened, or when the chosen row is further down; else the first `limit`. */
export function shownRows(t: KitTable, limit: number, opened: boolean): KitRow[] {
	return opened || t.rows.findIndex((r) => r.sel) >= limit ? t.rows : t.rows.slice(0, limit);
}
/** The rows the phone list leaves for its "+ N more" line. */
export function phoneMore(items: KitItem[], opened: (t: KitTable) => boolean): number {
	return items
		.filter((i): i is KitTable => i.k === 'table')
		.reduce((n, t) => n + t.rows.length - shownRows(t, TABLE_ROWS.phone, opened(t)).length, 0);
}
export function phoneLis(items: KitItem[], opened: (t: KitTable) => boolean): PhoneLi[] {
	const out: PhoneLi[] = [];
	for (const it of items) {
		if (it.k === 'table') {
			for (const row of shownRows(it, TABLE_ROWS.phone, opened(it)))
				out.push({ kind: 'row', row, open: it.open });
			if (!it.rows.length && it.empty) out.push({ kind: 'row', row: { id: '', cells: [{ t: it.empty }] } });
		} else if (it.k === 'kv') for (const [k, v] of it.pairs) out.push({ kind: 'kv', k, v });
		else if (it.k === 'list') for (const t of it.items) out.push({ kind: 'line', t });
	}
	return out;
}
/** The phone card's second box: notes, fields and logs. */
export const phoneExtras = (items: KitItem[]): KitItem[] =>
	items.filter((i) => ['note', 'field', 'log', 'chart', 'chips', 'hist'].includes(i.k));
/** The empty state's heading is its first sentence; the rest is its line under it. */
export function splitSentence(text: string): [string, string] {
	const cut = text.search(/(?<=\.)\s/);
	return cut < 0 ? [text, ''] : [text.slice(0, cut), text.slice(cut + 1)];
}

/**
 * A screen's body in the approved kit, laid out exactly as the generator behind the two approved
 * carousels lays it out: figures four across, banners, small cards two to a row, big cards alone;
 * on the phone, figures two across, cards as a heading, a list and a box, and buttons full width.
 */
@Component({
	selector: 'rc-k-blocks',
	imports: [NgTemplateOutlet, KitIconDirective, KitArea, KitHex, KitBeats],
	changeDetection: ChangeDetectionStrategy.OnPush,
	host: { style: 'display: contents' },
	templateUrl: './blocks.html',
})
export class KitBlocks {
	protected readonly vp = inject(Viewport);
	readonly blocks = input.required<KitBlock[]>();
	/** The screen's icon: an empty card without its own icon shows it in its orb. */
	readonly icon = input('tabler/circle-dashed');

	protected readonly stats = computed(() =>
		this.blocks()
			.filter((b): b is Extract<KitBlock, { k: 'stat' }> => b.k === 'stat')
			.slice(0, 4),
	);
	protected readonly rows = computed(() => deskRows(this.blocks()));
	protected readonly phoneBlocks = computed(() =>
		this.blocks().filter((b) => b.k !== 'stat' && (b.k !== 'card' || phoneHasBody(b))),
	);

	protected readonly toneIcon = (tone: Tone | undefined): [string, string] => (tone && TONE_ICON[tone]) || INFO;
	protected readonly edge = (tone: Tone | undefined) => BANNER_EDGE[tone ?? ''] ?? null;
	protected readonly chipText = chipText;
	protected readonly rowMeta = rowMeta;
	protected readonly rowPill = rowPill;
	protected readonly toneBar = toneBar;
	protected readonly phoneLis = phoneLis;
	protected readonly switchChips = switchChips;
	protected readonly rowActs = rowActs;
	protected readonly rowBeats = rowBeats;
	/** A phone row's columns: its words, then its status chip and buttons (or the chevron). */
	protected liColumns(row: KitRow): string {
		const right = (rowPill(row) ? 1 : 0) + rowActs(row).length;
		return `minmax(0, 1fr)${' auto'.repeat(Math.max(1, right))}`;
	}
	protected readonly phoneMore = phoneMore;
	/** Tables opened past their first rows, by their heading (kept while the data refreshes). */
	private readonly opened = signal<ReadonlySet<string>>(new Set());
	protected readonly isOpened = (t: KitTable): boolean => this.opened().has(t.head.join('|'));
	protected deskTableRows(t: KitTable): KitRow[] {
		return shownRows(t, TABLE_ROWS.desk, this.isOpened(t));
	}
	/** "+ N more": the tables among these items show every row. */
	protected openTables(items: KitItem[]): void {
		const keys = items.filter((i): i is KitTable => i.k === 'table').map((t) => t.head.join('|'));
		this.opened.update((s) => new Set([...s, ...keys]));
	}
	protected readonly phoneExtras = phoneExtras;
	protected readonly split = splitSentence;
	protected readonly src = iconifySrc;
	protected readonly isLogo = (name: string | undefined) => !!name?.startsWith('logos/');
	protected cardItems(card: KitCard): KitItem[] {
		return card.items ?? [];
	}
	protected itemStats(card: KitCard) {
		return this.cardItems(card).filter((i): i is Extract<KitItem, { k: 'stat' }> => i.k === 'stat');
	}
	protected asCard(b: KitBlock): KitCard {
		return b as KitCard;
	}
	protected pairOf(r: DeskRow): [KitCard, KitCard] | null {
		return 'pair' in r ? r.pair : null;
	}
	/** The block of a row that is not a pair (the template asks only after pairOf said no). */
	protected oneOf(r: DeskRow): KitBlock {
		return (r as { one: KitBlock }).one;
	}
	/** A log is shown a line per row, as in the kit's live logs. */
	protected lines(text: string): string[] {
		return text.split('\n').filter((l) => l.trim());
	}
	/** A histogram bar's height: its share of the tallest bar, at least a sliver so empty buckets show. */
	protected barHeight(values: number[], n: number): number {
		const top = Math.max(1, ...values);
		return Math.max(3, Math.round((n / top) * 100));
	}
	protected btnClass(a: KitButton): string {
		return a.primary ? 'btn p' : a.tone ? `btn ${a.tone}` : 'btn';
	}
	protected onField(f: KitField, e: Event): void {
		f.set?.((e.target as HTMLInputElement).value);
	}
}
