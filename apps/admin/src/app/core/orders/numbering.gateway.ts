import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { lostCodeOf } from '@saha-textile/http-transport';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	DocumentNumberingView,
	DocumentNumberingWrite,
	NumberingGoLiveConfirm,
	OpeningNumberSaved,
	OpeningNumberWrite,
	SeriesFormatPreview,
	SeriesFormatPreviewResult,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const NUMBERING_KEYS = {
	view: ['document-numbering'] as const,
};

/**
 * Settings › Document numbering (numbering review, 23 Dec 2026, N6): every series with its format and where it stands,
 * the number formats, opening numbers and the go-live answer. Examples, next numbers and refusals all come from the
 * server; this screen works none of them out.
 */
@Injectable({ providedIn: 'root' })
export class NumberingGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/order-settings/numbering${path}`;

	view(): Observable<DocumentNumberingView> {
		return this.http.get<DocumentNumberingView>(this.api());
	}

	save(write: DocumentNumberingWrite): Observable<DocumentNumberingView> {
		return this.http.post<DocumentNumberingView>(this.api(), write);
	}

	preview(write: SeriesFormatPreview): Observable<SeriesFormatPreviewResult> {
		return this.http.post<SeriesFormatPreviewResult>(this.api('/preview'), write);
	}

	setOpeningNumber(write: OpeningNumberWrite): Observable<OpeningNumberSaved> {
		return this.http.post<OpeningNumberSaved>(this.api('/opening-number'), write);
	}

	confirmOpening(write: NumberingGoLiveConfirm): Observable<DocumentNumberingView> {
		return this.http.post<DocumentNumberingView>(this.api('/opening-confirmed'), write);
	}
}

/** The first refusal of a failed call: its code and the values the server sent for the screen's words. */
function firstRefusal(error: unknown): { code: string; params: Record<string, string | number> } | null {
	const outer = (error as { error?: unknown } | null)?.error;
	const wrapped = outer && typeof outer === 'object' ? (outer as { error?: unknown }).error : undefined;
	const body = wrapped && typeof wrapped === 'object' ? wrapped : outer;
	const issues = body && typeof body === 'object' ? (body as { issues?: unknown }).issues : undefined;
	const issue = Array.isArray(issues)
		? (issues[0] as { code?: unknown; message?: unknown; params?: unknown } | undefined)
		: undefined;
	// A coded refusal names its code; a refused field (the prefix's shape) sends its code as the message.
	const code = typeof issue?.code === 'string' ? issue.code : issue?.message;
	if (!issue || typeof code !== 'string') return null;
	const params = issue.params && typeof issue.params === 'object' ? issue.params : {};
	return { code, params: params as Record<string, string | number> };
}

/** The codes this screen has its own words for (`doc_numbering_err_<code>`); any other refusal gets the general line. */
const KNOWN_REFUSALS = new Set([
	'repeats_each_year',
	'order_start_below_issued',
	'too_long_for_gst',
	'not_unique_without_separators',
	'locked_after_first_issue',
	'prefix_clash',
	'prefix_shape',
	'stale_revision',
	'numbering_settings_unreadable',
	'numbering_super_admin_only',
	'opening_number_super_admin_only',
	'opening_numbers_none_saved',
	'registration_required',
	'registration_not_used',
	'registration_unknown',
	'opening_year_unknown',
	'opening_number_too_long',
	'opening_already_set',
	'series_already_issued',
]);

/** A failed numbering call as a translation key with its values. */
export function numberingProblem(error: unknown): { key: string; params: Record<string, string | number> } {
	const lost = lostCodeOf(error);
	if (lost) return { key: lost, params: {} };
	const refusal = firstRefusal(error);
	return refusal && KNOWN_REFUSALS.has(refusal.code)
		? { key: `doc_numbering_err_${refusal.code}`, params: refusal.params }
		: { key: 'doc_numbering_err_general', params: {} };
}
