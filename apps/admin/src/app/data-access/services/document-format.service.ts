import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { onceFor, onceStep } from '@core/interceptors/once-saves';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { environment } from '../../../../public/environments/environment';

import type {
	DocumentFormat,
	DocumentFormatCreate,
	DocumentFormatPreview,
	DocumentFormatsView,
	DocumentFormatSwitchResult,
	DocumentFormatWrite,
	DocumentSignatureList,
	DocumentSignatureUpload,
	DocumentSignatureUse,
	DocumentSignatureView,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

const base = `${environment.apiUrl}/admin/document-formats`;
const id = (value: string) => encodeURIComponent(value);
/**
 * These screens say what went wrong themselves, in the refusal's own words (`DOCUMENT_FORMATS_PAGES`), so the general
 * notice stays quiet and nothing is said twice.
 */
const quiet = () => new HttpContext().set(QUIET_ERRORS, true);

/** Settings › Document formats and the format builder (bundle builder brief F01–F05, approved 2026-11-22). */
@Injectable({ providedIn: 'root' })
export class DocumentFormatService {
	private readonly http = inject(HttpClient);

	list(): Observable<DocumentFormatsView> {
		return this.http.get<DocumentFormatsView>(base);
	}

	one(formatId: string): Observable<DocumentFormat> {
		return this.http.get<DocumentFormat>(`${base}/${id(formatId)}`, { context: quiet() });
	}

	/** Named by its document and its name: the list stays open over many new layouts. */
	create(body: DocumentFormatCreate): Observable<DocumentFormat> {
		return this.http.post<DocumentFormat>(base, body, { context: onceFor(`${body.doc}/${body.name}`, quiet()) });
	}

	save(formatId: string, body: DocumentFormatWrite): Observable<DocumentFormat> {
		return this.http.put<DocumentFormat>(`${base}/${id(formatId)}`, body, { context: quiet() });
	}

	duplicate(formatId: string): Observable<DocumentFormat> {
		return this.http.post<DocumentFormat>(`${base}/${id(formatId)}/duplicate`, {}, { context: quiet() });
	}

	/** Brief 26 N12: delete a format not in use, when its document keeps another. */
	remove(formatId: string): Observable<{ done: true }> {
		return this.http.delete<{ done: true }>(`${base}/${id(formatId)}`, { context: quiet() });
	}

	switchOn(formatId: string): Observable<DocumentFormatSwitchResult> {
		return this.http.post<DocumentFormatSwitchResult>(
			`${base}/${id(formatId)}/switch-on`,
			{},
			{ context: quiet() },
		);
	}

	/** Always refused by the server with the reason (F03); the page shows it. */
	switchOff(formatId: string): Observable<never> {
		return this.http.post<never>(`${base}/${id(formatId)}/switch-off`, {}, { context: quiet() });
	}

	/** The live preview: the document's example drawn with these blocks, as HTML. */
	preview(formatId: string, body: DocumentFormatPreview): Observable<string> {
		return this.http.post(`${base}/${id(formatId)}/preview`, body, { responseType: 'text', context: quiet() });
	}

	/** The saved format's example as a PDF (eye and download buttons). */
	pdf(formatId: string): Observable<Blob> {
		return this.http.get(`${base}/${id(formatId)}/pdf`, { responseType: 'blob', context: quiet() });
	}

	/** PD6: signatures saved for formats, and whether this person may change them (a super admin). */
	signatures(): Observable<DocumentSignatureList> {
		return this.http.get<DocumentSignatureList>(`${base}/signatures`);
	}

	/**
	 * PD6: saves the picker's cut, a 900 × 300 PNG, as a signature (a super admin). Another cut is another signature; the
	 * same one, picked again because stamping it failed, is found.
	 */
	saveSignature(body: DocumentSignatureUpload): Observable<DocumentSignatureView> {
		return this.http.post<DocumentSignatureView>(`${base}/signatures`, body, {
			context: onceStep(onceFor(body.png, quiet())),
		});
	}

	/** PD6: stamps a saved signature on a format's signature block, or takes it off (null). */
	useSignature(formatId: string, body: DocumentSignatureUse): Observable<DocumentFormat> {
		return this.http.put<DocumentFormat>(`${base}/${id(formatId)}/signature`, body, { context: quiet() });
	}

	/** Preview PDF in the builder: unsaved blocks. */
	draftPdf(formatId: string, body: DocumentFormatPreview): Observable<Blob> {
		return this.http.post(`${base}/${id(formatId)}/pdf`, body, { responseType: 'blob', context: quiet() });
	}
}
