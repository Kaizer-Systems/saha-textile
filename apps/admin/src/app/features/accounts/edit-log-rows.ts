import { dateWords } from '@core/i18n/date-language';

import { historyWhen, type HistoryStep } from './voucher-history';

import type { EditLogEntry } from '@saha-textile/contracts';

/** One row of the Q11 edit log table, in words. */
export interface EditLogRow {
	when: string;
	who: string;
	what: string;
	field: string;
	before: string;
	after: string;
	why: string;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

const DASH = '—';
const text = (value: unknown): string => (value === null || value === undefined || value === '' ? DASH : String(value));

/** "25 Nov 10:41", as Q11 draws it, in India time. */
export function logWhen(iso: string): string {
	const at = new Date(iso);
	const day = dateWords(at.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }));
	const time = at.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
	return `${day} ${time}`;
}

/** A field as Q11 names it: `quantity:Cotton Handloom Saree` → "Cotton Handloom Saree · qty". */
function fieldName(field: string, t: Translate): string {
	if (field.startsWith('quantity:')) return `${field.slice('quantity:'.length)} · ${t('log_field_qty')}`;
	return t(`log_field_${field}`);
}

/** What the system posted at Issue: "Stock +1 BAN-3 · output tax −₹222.86 · refund due ₹4,680". */
function posted(metadata: Record<string, unknown>, t: Translate, inr: (value: number) => string): string {
	const stock = (metadata['stock'] as { sku: string; quantity: number }[]).map((s) => `+${s.quantity} ${s.sku}`);
	const inputTax = Number(metadata['inputTaxINR']);
	// Date rules, QG: a commercial note lowers no output tax; it names the GST we bear instead.
	const borne = metadata['gstBorneINR'];
	return [
		...(stock.length ? [t('log_posted_stock', { items: stock.join(', ') })] : []),
		borne === undefined
			? t('log_posted_tax', { amount: inr(Number(metadata['outputTaxINR'])) })
			: t('log_posted_gst_borne', { amount: inr(Number(borne)) }),
		...(inputTax > 0 ? [t('log_posted_input_tax', { amount: inr(inputTax) })] : []),
		t(`log_posted_refund_${String(metadata['refund'])}`, { amount: inr(Number(metadata['totalINR'])) }),
	].join(' · ');
}

/** One log entry's rows, before the table adds when and who. */
type EntryRow = Omit<EditLogRow, 'when' | 'who'>;

/** What an undone credit note took off the gift card again, and what was no longer there: a row, when it had given any. */
function promoRow(
	base: EntryRow,
	m: Record<string, unknown>,
	t: Translate,
	inr: (value: number) => string,
): EntryRow[] {
	const said = (['promoTakenBackINR', 'promoNotTakenBackINR'] as const)
		.filter((key) => m[key] !== undefined)
		.map((key) => t(`log_${key}`, { amount: inr(Number(m[key])) }));
	return said.length ? [{ ...base, field: t('log_field_promo'), after: said.join(' · ') }] : [];
}

/** One audit entry as Q11's rows: one per changed field (the table) or one line each (the History). */
function entryRows(entry: EditLogEntry, t: Translate, inr: (value: number) => string): EntryRow[] {
	const rows: EntryRow[] = [];
	const base = { field: DASH, before: DASH, after: DASH, why: DASH };
	const m = entry.metadata;
	switch (entry.action) {
		case 'creditNote.draft':
			rows.push({
				...base,
				what: t('log_drafted'),
				after: m['from']
					? t('log_from_return', { number: m['from'] })
					: t(`cn_kind_${String(m['kind'] ?? 'goods_returned')}`),
			});
			break;
		case 'creditNote.save':
			if (!entry.diffs.length) rows.push({ ...base, what: t('log_saved') });
			for (const diff of entry.diffs)
				rows.push({
					...base,
					what: t('log_edited'),
					field: fieldName(diff.field, t),
					before: text(diff.before),
					after: text(diff.after),
				});
			break;
		case 'creditNote.issue':
			rows.push({ ...base, what: t('log_issued'), field: t('log_field_number'), after: text(m['number']) });
			break;
		case 'creditNote.posted':
			rows.push({ ...base, what: t('log_posted'), field: t('log_field_books'), after: posted(m, t, inr) });
			break;
		case 'creditNote.print':
		case 'orderReturn.print':
		case 'refundVoucher.print':
			rows.push({ ...base, what: t('log_printed'), after: 'PDF' });
			break;
		case 'creditNote.cancel_refused':
			rows.push({
				...base,
				what: t('log_tried_cancel'),
				after: t('log_refused', {
					why: (m['why'] as string[]).map((w) => t(`log_refused_${w}`)).join(', '),
				}),
			});
			break;
		case 'creditNote.cancel':
			rows.push({ ...base, what: t('log_cancelled'), why: text(m['reason']) });
			rows.push(...promoRow({ ...base, what: t('log_cancelled') }, m, t, inr));
			break;
		case 'creditNote.refund':
			rows.push({
				...base,
				what: t('log_refunded'),
				field: t('log_field_refund'),
				after: text(m['reference']),
			});
			break;
		// B7-ED5: a paid refund reversed, or its money recorded coming back: due again either way.
		case 'creditNote.refund_reversed':
		case 'creditNote.refund_came_back':
			rows.push({
				...base,
				what: t(entry.action === 'creditNote.refund_reversed' ? 'log_refund_reversed' : 'log_refund_came_back'),
				field: t('log_field_refund'),
				before: `${t('log_refund_paid')} · ${text(m['reference'])}`,
				after: t('log_refund_due'),
				why: text(m['reason']),
			});
			break;
		case 'debitNote.issue':
			rows.push({
				...base,
				what: t('log_debit_note'),
				field: t('log_field_number'),
				after: text(m['number']),
				why: text(m['reason']),
			});
			rows.push(...promoRow({ ...base, what: t('log_debit_note') }, m, t, inr));
			break;
		case 'document.lock.take_over': {
			const holder = entry.diffs[0];
			rows.push({
				...base,
				what: t('log_took_over'),
				before: text(holder?.before),
				after: text(holder?.after),
			});
			break;
		}
		case 'refundVoucher.issue':
			rows.push({
				...base,
				what: t(`log_rf_issued_${String(m['reason'])}`),
				field: t('log_field_number'),
				after: text(m['number']),
			});
			break;
		// Owner, 7 Dec 2026: rupee money to the wallet because the buyer asked: how, and their words.
		case 'refundVoucher.buyer_asked':
		case 'creditNote.buyer_asked':
			rows.push({
				...base,
				what: t('log_buyer_asked'),
				field: t(`rf_asked_how_${String(m['how'])}`),
				after: `“${text(m['words'])}”`,
			});
			break;
		// B7-RF3: a refusal gives the gateway's own words as the Why.
		case 'refundVoucher.outcome':
			rows.push({
				...base,
				what: t(`log_rf_outcome_${String(m['how'])}_${String(m['status'])}`),
				why: text(m['refusal']),
			});
			break;
		case 'refundVoucher.retry':
		case 'refundVoucher.by_hand': {
			const status = entry.diffs[0];
			rows.push({
				...base,
				what: t(entry.action === 'refundVoucher.retry' ? 'log_rf_retry' : 'log_rf_by_hand'),
				field: t('log_field_status'),
				before: status?.before ? t(`rf_status_${String(status.before)}`) : DASH,
				after: status?.after ? t(`rf_status_${String(status.after)}`) : DASH,
				why: text(m['refusal']),
			});
			break;
		}
		case 'selfInvoice.create':
			rows.push({ ...base, what: t('log_drafted'), after: `${text(m['supplier'])} · ${text(m['what'])}` });
			break;
		case 'selfInvoice.save':
			if (!entry.diffs.length) rows.push({ ...base, what: t('log_saved') });
			for (const diff of entry.diffs) {
				const shown = (value: unknown) => (diff.field === 'taxable' ? inr(Number(value)) : text(value));
				rows.push({
					...base,
					what: t('log_edited'),
					field: fieldName(diff.field, t),
					before: shown(diff.before),
					after: shown(diff.after),
				});
			}
			break;
		case 'selfInvoice.delete':
			rows.push({ ...base, what: t('log_deleted_draft') });
			break;
		case 'selfInvoice.issue':
			rows.push({
				...base,
				what: t('log_issued'),
				field: t('log_field_number'),
				after: text(m['number']),
				why:
					[
						m['late'] ? t('si_late') : '',
						// Issued beside another of the same supplier, rule and month: which one, and the reason given.
						m['besides'] ? t('log_si_besides', { number: m['besides'], reason: m['reason'] }) : '',
					]
						.filter(Boolean)
						.join(' · ') || DASH,
			});
			break;
		case 'selfInvoice.pay': {
			const paid = entry.diffs[0];
			rows.push({
				...base,
				what: t('log_paid'),
				field: t('log_field_paid'),
				before: inr(Number(paid?.before)),
				after: inr(Number(paid?.after)),
			});
			break;
		}
		case 'paymentVoucher.issue':
			rows.push({
				...base,
				what: t('log_pv_issued'),
				field: t('log_field_number'),
				after: text(m['number']),
				why: t('log_pv_against', { number: text(m['against']) }),
			});
			break;
		case 'selfInvoice.print':
		case 'paymentVoucher.print':
			rows.push({ ...base, what: t('log_printed'), after: 'PDF' });
			break;
		case 'selfInvoice.cancel_refused':
		case 'paymentVoucher.cancel_refused':
			rows.push({
				...base,
				what: t('log_tried_cancel'),
				after: t('log_refused', { why: t(`si_problem_${String(m['why'])}`) }),
			});
			break;
		case 'selfInvoice.cancel':
		case 'paymentVoucher.cancel':
			rows.push({ ...base, what: t('log_cancelled'), why: text(m['reason']) });
			break;
		case 'document.lock.ask_release':
			rows.push({ ...base, what: t('log_asked_release') });
			break;
		default:
			rows.push({ ...base, what: entry.action });
	}
	return rows;
}

/**
 * The audit rows of one document as Q11's table: one row per changed field, the person's role beside their name
 * the first time they appear, and the system's own rows as "System".
 */
export function editLogRows(
	entries: readonly EditLogEntry[],
	t: Translate,
	inr: (value: number) => string,
): EditLogRow[] {
	const named = new Set<string>();
	return entries.flatMap((entry) => {
		let who = entry.who ?? t('log_system');
		if (entry.who && entry.role && !named.has(entry.who)) who = `${entry.who} (${entry.role})`;
		if (entry.who) named.add(entry.who);
		const when = logWhen(entry.at);
		return entryRows(entry, t, inr).map((row) => ({ when, who, ...row }));
	});
}

/** Each step's icon, as the voucher History draws its own (B9-HIST, picture r9-hist). */
const HISTORY_ICONS: Readonly<Record<string, string>> = {
	'creditNote.draft': 'ri-file-text-line',
	'selfInvoice.create': 'ri-file-text-line',
	'creditNote.save': 'ri-edit-line',
	'selfInvoice.save': 'ri-edit-line',
	'creditNote.issue': 'ri-check-line',
	'creditNote.posted': 'ri-check-line',
	'creditNote.refund': 'ri-check-line',
	'refundVoucher.issue': 'ri-check-line',
	'refundVoucher.outcome': 'ri-check-line',
	'refundVoucher.by_hand': 'ri-check-line',
	'selfInvoice.issue': 'ri-check-line',
	'selfInvoice.pay': 'ri-check-line',
	'paymentVoucher.issue': 'ri-check-line',
	'refundVoucher.retry': 'ri-refresh-line',
	'creditNote.print': 'ri-printer-line',
	'orderReturn.print': 'ri-printer-line',
	'refundVoucher.print': 'ri-printer-line',
	'selfInvoice.print': 'ri-printer-line',
	'paymentVoucher.print': 'ri-printer-line',
	'refundVoucher.buyer_asked': 'ri-chat-1-line',
	'creditNote.buyer_asked': 'ri-chat-1-line',
	'creditNote.cancel': 'ri-arrow-go-back-line',
	'selfInvoice.cancel': 'ri-arrow-go-back-line',
	'paymentVoucher.cancel': 'ri-arrow-go-back-line',
	'creditNote.refund_reversed': 'ri-arrow-go-back-line',
	'creditNote.refund_came_back': 'ri-arrow-go-back-line',
	'debitNote.issue': 'ri-arrow-go-back-line',
};

/** A cancel's own status change, in the document's status words ("Status: Paid → Cancelled."). */
const STATUS_WORDS: Readonly<Record<string, string>> = {
	'selfInvoice.cancel': 'si_status_',
	'paymentVoucher.cancel': 'pv_status_',
};

/** A row's lines: each field it changed ("Field: From → To." or, with no From, "Field: To."), its value, its why. */
function rowLines(row: EntryRow, whyIsReason: boolean, t: Translate): string[] {
	const lines: string[] = [];
	if (row.field !== DASH)
		lines.push(
			row.before === DASH
				? t('vh_field_set', { field: row.field, after: row.after })
				: t('vh_field_changed', { field: row.field, before: row.before, after: row.after }),
		);
	else if (row.before !== DASH) lines.push(`${row.before} → ${row.after}`);
	else if (row.after !== DASH) lines.push(row.after);
	if (row.why !== DASH) lines.push(whyIsReason ? t('vh_reason', { reason: row.why }) : row.why);
	return lines;
}

/**
 * B9-HIST (owner, 23 Dec 2026): a document's log as the History the voucher page shows (B8-HIST), one step per log
 * entry: its icon, what happened, when (as vouchers write it), who ("the app" for the app's own steps), then each field
 * it changed and its reason. A payment voucher's "Against …" is not a reason, so it reads as a plain line; a cancel
 * also says the status it changed.
 */
export function editLogHistory(
	entries: readonly EditLogEntry[],
	t: Translate,
	inr: (value: number) => string,
): HistoryStep[] {
	return entries.map((entry) => {
		const rows = entryRows(entry, t, inr);
		const prefix = STATUS_WORDS[entry.action];
		const status = prefix
			? entry.diffs
					.filter((diff) => diff.field === 'status')
					.map((diff) =>
						t('vh_field_changed', {
							field: t('log_field_status'),
							before: t(`${prefix}${String(diff.before)}`),
							after: t(`${prefix}${String(diff.after)}`),
						}),
					)
			: [];
		const failed = entry.action === 'refundVoucher.outcome' && entry.metadata['status'] === 'failed';
		return {
			icon: failed ? 'ri-error-warning-line' : (HISTORY_ICONS[entry.action] ?? 'ri-information-line'),
			what: (rows[0] as EntryRow).what,
			when: historyWhen(entry.at),
			who: entry.who ?? t('vh_the_app'),
			lines: [...status, ...rows.flatMap((row) => rowLines(row, entry.action !== 'paymentVoucher.issue', t))],
		};
	});
}
