import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	PaperBookRow,
	PaperBooksView,
	PaperBookWrite,
	PaperLeafCancel,
	PaperLeavesQuery,
	PaperLeavesView,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const PAPER_BOOK_KEYS = {
	/** The books, and with them every page of leaves read. */
	list: ['paper-books'] as const,
	page: (id: string, query: PaperLeavesQuery) => ['paper-books', id, query] as const,
};

/**
 * The paper invoice books (date rules, version 2, 26 Dec 2026): set up beside the number series, and each book's leaves.
 * The counts, the missing leaves and the refusals all come from the server.
 */
@Injectable({ providedIn: 'root' })
export class PaperBooksGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (id = '', path = '') =>
		`${runtimeConfig.apiUrl}/admin/paper-books${id && `/${encodeURIComponent(id)}`}${path}`;

	list(): Observable<PaperBooksView> {
		return this.http.get<PaperBooksView>(this.api());
	}

	/** Adds a book (`id` null) or saves one over the revision its editor read. */
	save(id: string | null, write: PaperBookWrite): Observable<PaperBookRow> {
		return this.http.post<PaperBookRow>(this.api(id ?? ''), write);
	}

	leaves(id: string, { tab, page, pageSize }: PaperLeavesQuery): Observable<PaperLeavesView> {
		return this.http.get<PaperLeavesView>(this.api(id, '/leaves'), { params: { tab, page, pageSize } });
	}

	cancel(id: string, leaf: number, write: PaperLeafCancel): Observable<void> {
		return this.http.post<void>(this.api(id, `/leaves/${leaf}/cancel`), write);
	}
}
