import { dateWords } from '@core/i18n/date-language';

import type { EditLogEntry, JournalVoucher, VoucherHistory } from '@saha-textile/contracts';

/** One step beneath a voucher (D5, as drawn): its icon, what happened, when, who, and exactly what changed. */
export interface HistoryStep {
	icon: string;
	what: string;
	when: string;
	who: string;
	lines: string[];
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** What the history needs from the page: words, amounts, and the names of ledgers and locations. */
export interface HistoryWords {
	t: Translate;
	inr: (paise: number) => string;
	ledger: (id: string) => string;
	location: (id: string) => string;
	/** E3: a document posted this entry, so its first step is "Posted by its document", naming its kind. */
	byDocument: boolean;
	documentKind: string;
	/** The document's source type: B7-ED5's documents say what they did ("was dispatched and posted this entry"). */
	documentType?: string;
}

/** Documents whose posting step says what the document did, in its own words (B7-ED5, as drawn). */
const OWN_POSTED_WORDS: readonly string[] = [
	'stockTransfer',
	'purchaseReturn',
	'purchaseReturnWrittenOff',
	'creditNoteRefund',
];

/** "18 Dec 2026, 10:02", as drawn, in India time; Bengali month words in Bengali (BN-3). */
export function historyWhen(iso: string): string {
	const at = new Date(iso);
	const day = dateWords(
		at.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }),
	);
	const time = at.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
	return `${day}, ${time}`;
}

/** "18 Dec 2026" for a day ("2026-12-18"). */
export function historyDay(day: string): string {
	return dateWords(
		new Date(`${day}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }),
	);
}

/** "19 Dec" for a moment, as the books line of an edit says it. */
export function historyShortDay(iso: string): string {
	return dateWords(
		new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }),
	);
}

/** "a, b and c" in the admin's language. */
function listOf(items: readonly string[], t: Translate): string {
	if (items.length < 2) return items.join('');
	return `${items.slice(0, -1).join(', ')} ${t('vh_and')} ${items.at(-1) as string}`;
}

/** One changed field of one line, from either log: the edit's `line:2:ledgerId` or a draft's `lines[2].ledger`. */
interface LineChange {
	field: 'ledger' | 'location' | 'debit' | 'credit' | 'note';
	line: number;
	before: string;
	after: string;
}

const LINE_FIELD: Record<string, LineChange['field']> = {
	ledgerId: 'ledger',
	ledger: 'ledger',
	locationId: 'location',
	location: 'location',
	debitPaise: 'debit',
	debit: 'debit',
	creditPaise: 'credit',
	credit: 'credit',
	narration: 'note',
};

const DASH = '—';

/** A line as words: "Input CGST ₹0.38 at Kolkata warehouse" (an edit's whole line, or a draft's words as written). */
function lineWords(value: unknown, w: HistoryWords): string {
	if (typeof value === 'string') return value;
	const line = value as { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number };
	return w.t('vh_line_words', {
		ledger: w.ledger(line.ledgerId),
		amount: w.inr(line.debitPaise || line.creditPaise),
		location: w.location(line.locationId),
	});
}

/**
 * Exactly what changed, as sentences: the same change on several lines said once ("Location on all 4 lines:
 * Kolkata warehouse → Salt Lake store."), a narration added or removed, a line added or removed as a whole.
 */
export function changeWords(diffs: EditLogEntry['diffs'], lineCount: number, w: HistoryWords): string[] {
	const { t } = w;
	const shown = (field: LineChange['field'], value: unknown, ids: boolean): string => {
		if (value === null || value === undefined || value === '') return DASH;
		if (field === 'debit' || field === 'credit') return w.inr(Number(value));
		if (ids && field === 'ledger') return w.ledger(String(value));
		if (ids && field === 'location') return w.location(String(value));
		return String(value);
	};
	const changes: LineChange[] = [];
	const out: string[] = [];
	for (const diff of diffs) {
		const edit = /^line:(\d+)(?::(\w+))?$/.exec(diff.field);
		const draft = /^lines\[(\d+)\](?:\.(\w+))?$/.exec(diff.field);
		const parts = edit ?? draft;
		if (parts && !parts[2]) {
			const number = Number(parts[1]);
			out.push(
				diff.before === null || diff.before === undefined
					? t('vh_line_added', { line: number, words: lineWords(diff.after, w) })
					: diff.after === null || diff.after === undefined
						? t('vh_line_removed', { line: number, words: lineWords(diff.before, w) })
						: t('vh_line_changed', {
								line: number,
								before: lineWords(diff.before, w),
								after: lineWords(diff.after, w),
							}),
			);
		} else if (parts) {
			const field = LINE_FIELD[parts[2] as string] ?? 'note';
			changes.push({
				field,
				line: Number(parts[1]),
				before: shown(field, diff.before, !!edit),
				after: shown(field, diff.after, !!edit),
			});
		} else if (diff.field === 'narration') {
			out.push(
				!diff.before
					? t('vh_narration_added')
					: !diff.after
						? t('vh_narration_removed')
						: t('vh_field_changed', {
								field: t('vh_field_narration'),
								before: diff.before,
								after: diff.after,
							}),
			);
		} else {
			const value = (v: unknown) =>
				v === null || v === undefined || v === ''
					? DASH
					: diff.field === 'kind'
						? t(`accounts_kind_${String(v)}`)
						: diff.field === 'date' || diff.field === 'reverseOn'
							? historyDay(String(v))
							: String(v);
			out.push(
				t('vh_field_changed', {
					field: t(`vh_field_${diff.field}`),
					before: value(diff.before),
					after: value(diff.after),
				}),
			);
		}
	}
	// The same change on several lines, said once.
	const groups = new Map<string, LineChange[]>();
	for (const change of changes) {
		const key = `${change.field}|${change.before}|${change.after}`;
		groups.set(key, [...(groups.get(key) ?? []), change]);
	}
	const said: string[] = [];
	for (const group of groups.values()) {
		const [first] = group as [LineChange];
		const where =
			group.length === 1
				? t('vh_on_line', { line: first.line })
				: group.length === lineCount
					? t('vh_on_all_lines', { count: lineCount })
					: t('vh_on_lines', {
							lines: listOf(
								group.map((c) => String(c.line)),
								t,
							),
						});
		said.push(
			t('vh_line_field_changed', {
				field: t(`vh_field_${first.field}`),
				where,
				before: first.before,
				after: first.after,
			}),
		);
	}
	return [...said, ...out];
}

/** A version's lines in one sentence: "Repairs ₹25,000.00 · HDFC current ₹25,000.00", with where when all agree. */
function linesWords(lines: readonly { ledger: string; paise: number; location: string }[], w: HistoryWords): string {
	const items = lines.map((line) => `${line.ledger} ${w.inr(line.paise)}`).join(' · ');
	const places = [...new Set(lines.map((line) => line.location))];
	return places.length === 1 ? w.t('vh_lines_at', { lines: items, location: places[0] }) : items;
}

const versionLines = (version: JournalVoucher, w: HistoryWords) =>
	linesWords(
		version.lines.map((line) => ({
			ledger: w.ledger(line.ledgerId),
			paise: line.debitPaise || line.creditPaise,
			location: w.location(line.locationId),
		})),
		w,
	);

/**
 * D5: the history beneath a voucher, oldest first, as drawn: drafted by the app (from which bank line, by which rule,
 * with which lines), edited before confirming, confirmed (posted as which number, matched to what) or simply posted,
 * every later version with its reason and what changed, and a reversal with why. The ledger's own rows for each
 * posting and reversal are told through these steps, so they are not repeated.
 */
export function historySteps(history: VoucherHistory, w: HistoryWords): HistoryStep[] {
	const { t } = w;
	const steps: HistoryStep[] = [];
	const confirmed = history.entries.some((entry) => entry.action === 'voucher.confirmed');
	const first = history.versions[0];
	let posted = false;
	for (const entry of history.entries) {
		const m = entry.metadata;
		const base = { when: historyWhen(entry.at), who: entry.who ?? t('vh_the_app') };
		const number = String(m['number'] ?? '');
		switch (entry.action) {
			case 'voucher.drafted': {
				const lines =
					(m['lines'] as {
						ledgerName: string;
						locationName: string;
						debitPaise: number;
						creditPaise: number;
					}[]) ?? [];
				const why = String(m['why'] ?? '');
				const from = t('vh_from_bank_line', { line: String(m['bankLine'] ?? '') });
				steps.push({
					...base,
					icon: 'ri-magic-line',
					what: t('vh_drafted'),
					lines: [
						why ? `${from}${t('vh_by_rule', { rule: why.split(':').at(-1) })}` : `${from}.`,
						...(lines.length
							? [
									linesWords(
										lines.map((l) => ({
											ledger: l.ledgerName,
											paise: l.debitPaise || l.creditPaise,
											location: l.locationName,
										})),
										w,
									),
								]
							: []),
					],
				});
				break;
			}
			case 'voucher.draft_edited':
				steps.push({
					...base,
					icon: 'ri-edit-line',
					what: t('vh_edited_before_confirming'),
					lines: [changeWords(entry.diffs, first?.lines.length ?? 0, w).join(' ')],
				});
				break;
			case 'voucher.confirmed': {
				const matched = (m['matchedTo'] as { number: string; paise: number }[] | undefined) ?? [];
				steps.push({
					...base,
					icon: 'ri-check-line',
					what: t('vh_confirmed'),
					lines: [
						t('vh_posted_as', { number, version: 1 }),
						...(matched.length
							? [
									t('vh_bank_line_matched', {
										entries: listOf(
											matched.map((e) => `${e.number} (${w.inr(e.paise)})`),
											t,
										),
									}),
								]
							: []),
					],
				});
				break;
			}
			case 'accounts.voucher.post':
				// Version 1's own posting, unless a confirmation already told it; later versions are told by their edit.
				if (confirmed || posted || !first) break;
				posted = true;
				steps.push({
					...base,
					icon: w.byDocument ? 'ri-file-text-line' : 'ri-check-line',
					what: t(w.byDocument ? 'vh_posted_by_document' : 'vh_posted'),
					// G4c as drawn: a document's posting says which document; one typed by hand gives its lines.
					lines: w.byDocument
						? [
								t(
									OWN_POSTED_WORDS.includes(w.documentType ?? '')
										? `vh_document_posted_${w.documentType}`
										: 'vh_document_posted',
									{ kind: w.documentKind, number: first.source?.number ?? number },
								),
							]
						: [t('vh_posted_as', { number, version: 1 }), versionLines(first, w)],
				});
				break;
			case 'voucher.edited': {
				const version = Number(m['version']);
				const bank = String(m['bank'] ?? 'none');
				const lineCount = history.versions.find((v) => v.version === version)?.lines.length ?? 0;
				const changed = changeWords(entry.diffs, lineCount, w);
				steps.push({
					...base,
					icon: 'ri-history-line',
					what: t('vh_edited_version', { version }),
					lines: [
						t('vh_reason', { reason: String(m['reason'] ?? '') }),
						...(changed.length ? [changed.join(' ')] : []),
						t(`vh_in_books_${bank}`, {
							before: version - 1,
							version,
							day: historyShortDay(entry.at),
						}),
					],
				});
				break;
			}
			case 'voucher.reversed':
				steps.push({
					...base,
					icon: 'ri-arrow-go-back-line',
					what: t('vh_reversed'),
					lines: [
						m['automatic']
							? t('vh_reversed_on_its_day')
							: t('vh_reason', { reason: String(m['reason'] ?? '') }),
						t('vh_reversed_by', { number, day: historyDay(String(m['date'])) }),
					],
				});
				break;
			case 'accounts.voucher.reverse':
				// Told by the edit or the reversal step above.
				break;
			default:
				steps.push({ ...base, icon: 'ri-information-line', what: entry.action, lines: [] });
		}
	}
	return steps;
}
