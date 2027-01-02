import { Pipe, inject, type PipeTransform } from '@angular/core';

import { TranslocoService } from '@jsverse/transloco';
import { isRealDay } from '@saha-textile/core-domain/days';
import { formatQuantity, formatRupees, type SoldBy } from '@saha-textile/core-domain/purchasing';
import { gotNoAnswer } from '@saha-textile/http-transport';

import { dateWords } from '@core/i18n/date-language';

/**
 * Shared bits of the purchases and stock screens: money and quantities the way the API writes
 * them (English digits in every language, BN-3), status pills on the theme's own `status-*`
 * classes, and table cells built from escaped text only.
 */

export function escapeHtml(value: unknown): string {
	return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** ₹1,83,750 or ₹9,295.61; a dash for nothing. */
export function rupees(value: number | null | undefined): string {
	return value === null || value === undefined ? '—' : formatRupees(value);
}

/** An amount that can be below nil, with a true minus sign before it: −₹96.50. */
export function signedRupees(value: number): string {
	return value < 0 ? `−${rupees(-value)}` : rupees(value);
}

/** 7, or 42.5 m for fabric sold by the metre (stored as tenths, P11). */
export function quantity(units: number | null | undefined, soldBy: SoldBy = 'piece'): string {
	return units === null || units === undefined ? '—' : formatQuantity(units, soldBy);
}

/** Metres typed on a form → whole tenths; pieces stay whole. */
export function toUnits(typed: number, soldBy: SoldBy): number {
	return soldBy === 'metre' ? Math.round(typed * 10) : Math.round(typed);
}

/** Whole tenths → the number a metre box shows (2.5); pieces as they are. */
export function fromUnits(units: number, soldBy: SoldBy): number {
	return soldBy === 'metre' ? units / 10 : units;
}

/**
 * A day there isn't, as it was saved: "31 Jun 2026", which a browser would read as 1 July. The date rules refuse one now;
 * an entry saved before them keeps its own until it is put right.
 */
function dayAsSaved(value: string): string {
	return shortDate(`${value.slice(0, 8)}01`).replace(/^\d+/, value.slice(8));
}

/** `12 Nov 2026` from `2026-11-12` (or an instant), in India time. */
export function shortDate(value: string | null | undefined): string {
	if (!value) return '—';
	if (value.length === 10 && value.slice(8) > '28' && !isRealDay(value)) return dayAsSaved(value);
	const date = value.length === 10 ? new Date(`${value}T12:00:00+05:30`) : new Date(value);
	if (Number.isNaN(date.getTime())) return '—';
	return dateWords(
		date.toLocaleDateString('en-IN', {
			timeZone: 'Asia/Kolkata',
			day: 'numeric',
			month: 'short',
			year: 'numeric',
		}),
	);
}

/** `12 Nov 2026, 4:12 pm` in India time. */
export function shortDateTime(value: string | null | undefined): string {
	if (!value) return '—';
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return '—';
	const day = dateWords(
		date.toLocaleDateString('en-IN', {
			timeZone: 'Asia/Kolkata',
			day: 'numeric',
			month: 'short',
			year: 'numeric',
		}),
	);
	const time = date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
	return `${day}, ${time.toLowerCase()}`;
}

/** A status pill on the theme's order-list classes (`status-pending`, `status-completed`…). */
export function pill(kind: string, label: string): string {
	return `<div class="status-${escapeHtml(kind)}"><span>${escapeHtml(label)}</span></div>`;
}

/** The theme pill each document state wears (the brief's screens). */
export const PILLS = {
	entry: { draft: 'draft', checked: 'processing', posted: 'completed', void: 'cancelled' },
	payment: { unpaid: 'pending', part_paid: 'processing', paid: 'completed' },
	order: {
		draft: 'draft',
		sent: 'processing',
		part_received: 'pending',
		received: 'completed',
		closed_short: 'cancelled',
		cancelled: 'cancelled',
	},
	returns: { draft: 'draft', sent: 'processing', settled: 'completed' },
	stock: { in_stock: 'in_stock', low: 'pending', out: 'out_of_stock', made_to_order: 'processing' },
	count: {
		counting: 'processing',
		review: 'pending',
		awaiting_approval: 'awaiting_for_approval',
		posted: 'completed',
		cancelled: 'cancelled',
	},
	request: { pending: 'awaiting_for_approval', approved: 'completed', applied: 'completed', rejected: 'cancelled' },
} as const;

/** The words of an escaped piece of a cell, as a person reads them. */
export function plainText(escaped: string): string {
	return escaped
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&amp;/g, '&');
}

/** A name in a table's cell: two lines at most, and the whole of it on hover (`name-lines`, _table.scss). */
export function nameLines(name: unknown): string {
	const words = escapeHtml(name);
	if (!words) return '';
	return `<span class="name-lines" title="${words}">${words}</span>`;
}

/** An item cell: picture, name, SKU and options (the brief's line tables). Escaped throughout. */
export function itemCell(input: {
	imageUrl: string | null;
	title: string;
	sku: string;
	optionsLabel?: string | null;
	/** A line under the SKU, or several: each is drawn on its own line. */
	note?: string | readonly string[] | null;
}): string {
	const image = input.imageUrl
		? `<img src="${escapeHtml(input.imageUrl)}" alt="" width="40" height="52" class="rounded" style="object-fit:cover">`
		: `<div class="user-round" style="width:40px;height:52px"><h4>${escapeHtml(input.title.charAt(0).toUpperCase() || '•')}</h4></div>`;
	const options = input.optionsLabel ? ` · ${escapeHtml(input.optionsLabel)}` : '';
	const notes = typeof input.note === 'string' ? [input.note] : (input.note ?? []);
	const note = notes.map((line) => `<div class="small text-muted">${escapeHtml(line)}</div>`).join('');
	return `<div class="d-flex align-items-center gap-2 text-start">${image}<div><h6 class="mb-0">${nameLines(input.title)}</h6><small class="text-muted">${escapeHtml(input.sku)}${options}</small>${note}</div></div>`;
}

/** A spreadsheet-friendly file (UTF-8 with BOM so Excel reads ₹ and Bengali right), saved by the browser. */
export function downloadCsv(
	fileName: string,
	header: readonly string[],
	rows: ReadonlyArray<ReadonlyArray<string | number | null>>,
): void {
	const cell = (value: string | number | null) => {
		const text = value === null ? '' : String(value);
		return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
	};
	const body = [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n');
	const blob = new Blob(['﻿', body], { type: 'text/csv;charset=utf-8' });
	saveBlob(fileName, blob);
}

/** A printed document opens in a new tab, as Print pack list does. */
export function openPdf(blob: Blob): void {
	const url = URL.createObjectURL(blob);
	window.open(url, '_blank', 'noopener');
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function saveBlob(fileName: string, blob: Blob): void {
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = fileName;
	document.body.appendChild(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** One refusal from the API: its code (translated where a screen has words for it), its sentence, and what it is about. */
export interface ApiIssue {
	code: string;
	message: string;
	/** The line, field or document the refusal names (the second part of the issue's path), or null. */
	target: string | null;
	/** Plain values the API sent for the screen's own words (a coded refusal's `params`); absent when it sent none. */
	params?: Readonly<Record<string, string | number>>;
}

/** A coded refusal's values: the short texts and numbers of its `params`, or null when it carries none. */
function issueParams(value: unknown): Record<string, string | number> | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const kept = Object.entries(value).filter(
		(entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number',
	);
	return kept.length ? Object.fromEntries(kept) : null;
}

/**
 * Every refusal in an API error, in order. A call that got no answer gives an empty list: what the browser or a proxy says
 * of it is no refusal, and our words for it stand beside the error (`lostCodeOf`). The API's exception filter wraps every
 * refusal as `{ error: { code, message, issues } }`; a bare `{ issues }` body is read too.
 */
export function apiIssues(error: unknown): ApiIssue[] {
	const { error: outer, status = 400 } = (error ?? {}) as { error?: unknown; status?: number };
	if (outer instanceof Error || gotNoAnswer({ status, error: outer })) return [];
	const wrapped = outer && typeof outer === 'object' ? (outer as { error?: unknown }).error : undefined;
	const body = wrapped && typeof wrapped === 'object' ? wrapped : outer;
	if (!body || typeof body !== 'object') return [];
	const issues = (body as { issues?: unknown }).issues;
	if (!Array.isArray(issues)) {
		const message = (body as { message?: unknown }).message;
		return typeof message === 'string' && message ? [{ code: message, message, target: null }] : [];
	}
	return issues
		.filter(
			(issue): issue is { code?: unknown; message?: unknown; path?: unknown; params?: unknown } =>
				!!issue && typeof issue === 'object',
		)
		.map((issue) => {
			const path = Array.isArray(issue.path) ? issue.path.map(String) : [];
			const code = typeof issue.code === 'string' ? issue.code : (path[0] ?? 'refused');
			const params = issueParams(issue.params);
			return {
				code,
				message: typeof issue.message === 'string' ? issue.message : code,
				target: path.length > 1 ? String(path[1]) : null,
				...(params ? { params } : {}),
			};
		});
}

/** The first refusal's sentence, for a toast; `fallback` when the API sent none (network, server fault). */
export function apiProblem(error: unknown, fallback: string): string {
	return apiIssues(error)[0]?.message ?? fallback;
}

/**
 * The plain values the first refusal carries for the screen's own words (a late document's `bookOn` day, the year
 * to close first); none when the API sent none.
 */
export function apiIssueParams(error: unknown): Record<string, string | number> {
	const outer = (error as { error?: unknown } | null)?.error;
	const wrapped = outer && typeof outer === 'object' ? (outer as { error?: unknown }).error : undefined;
	const body = wrapped && typeof wrapped === 'object' ? wrapped : outer;
	const issues = body && typeof body === 'object' ? (body as { issues?: unknown }).issues : null;
	const params = Array.isArray(issues) ? (issues[0] as { params?: unknown } | undefined)?.params : null;
	const out: Record<string, string | number> = {};
	if (params && typeof params === 'object')
		for (const [key, value] of Object.entries(params))
			if (typeof value === 'string' || typeof value === 'number') out[key] = value;
	return out;
}

/**
 * A refusal's plain values written the way the screens write their own figures, by the ending of each name, as the API
 * names them (`refuse` in the purchases services): `…Qty` is a stock quantity (tenths of a metre when `soldBy` is
 * `metre`), `…INR` is rupees, `…On` is a day and `…At` an instant; the ending is left out of the name the words use. Any
 * other value is put in as it is.
 */
export function refusalValues(
	values: Readonly<Record<string, string | number>>,
	translate: (key: string, params: Record<string, string>) => string,
): Record<string, string> {
	const metres = values['soldBy'] === 'metre';
	return Object.fromEntries(
		Object.entries(values).map(([name, value]) => {
			if (name.endsWith('Qty'))
				return [
					name.slice(0, -3),
					metres
						? translate('unit_metres', { value: (Number(value) / 10).toFixed(1) })
						: quantity(Number(value)),
				];
			if (name.endsWith('INR')) return [name.slice(0, -3), rupees(Number(value))];
			if (name.endsWith('On')) return [name.slice(0, -2), shortDate(String(value))];
			if (name.endsWith('At')) return [name.slice(0, -2), shortDateTime(String(value))];
			return [name, String(value)];
		}),
	);
}

/** HTTP status of a failed call (409 is "someone else saved this first"). */
export function apiStatus(error: unknown): number | null {
	const status = (error as { status?: unknown } | null)?.status;
	return typeof status === 'number' ? status : null;
}

/**
 * A purchase warning's key as the API builds it (`purchaseWarningKey` in the contracts, which the browser imports
 * as types only): the code and its line, blank for the whole bill. Posting sends these (F-09).
 */
export function purchaseWarningKey(warning: { code: string; lineId?: string | null }): string {
	return `${warning.code}:${warning.lineId ?? ''}`;
}

/** A fresh key for a button that must never act twice (post, send, adjust). */
export function requestKey(prefix: string): string {
	return `${prefix}-${crypto.randomUUID()}`;
}

@Pipe({ name: 'rupees' })
export class RupeesPipe implements PipeTransform {
	transform(value: number | null | undefined): string {
		return rupees(value);
	}
}

/** 7, or "42.5 m" / "42.5 মি." in the admin's language (metres are stored as tenths, P11). */
@Pipe({ name: 'stockQty', pure: false })
export class StockQuantityPipe implements PipeTransform {
	private readonly transloco = inject(TranslocoService);

	transform(units: number | null | undefined, soldBy: SoldBy = 'piece'): string {
		if (units === null || units === undefined) return '—';
		return soldBy === 'metre'
			? this.transloco.translate('unit_metres', { value: (units / 10).toFixed(1) })
			: String(units);
	}
}

// Not pure: the date's month words follow a language switch at once (BN-3).
@Pipe({ name: 'shortDate', pure: false })
export class ShortDatePipe implements PipeTransform {
	transform(value: string | null | undefined): string {
		return shortDate(value);
	}
}

// Not pure: the date's month words follow a language switch at once (BN-3).
@Pipe({ name: 'shortDateTime', pure: false })
export class ShortDateTimePipe implements PipeTransform {
	transform(value: string | null | undefined): string {
		return shortDateTime(value);
	}
}
