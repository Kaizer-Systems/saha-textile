import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';

import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import { environment } from '../../../../public/environments/environment';

import type {
	AdminProductTagList,
	AdminProductTagListQuery,
	AdminProductTagRow,
	ProductTag,
	ProductTagOption,
	ProductTagRemoved,
	ProductTagWrite,
} from '@saha-textile/contracts';

/** Staff's tags on products (owner, 2026-12-25), from the admin API. Blog tags are another list, in `TagService`. */
@Injectable({ providedIn: 'root' })
export class ProductTagService {
	private readonly http = inject(HttpClient);
	private readonly base = (path = '') => `${environment.apiUrl}/admin/catalog/tags${path}`;

	list(query: Partial<AdminProductTagListQuery>): Observable<AdminProductTagList> {
		const params = Object.fromEntries(
			Object.entries(query).filter(([, value]) => value !== undefined && value !== ''),
		);
		return this.http.get<AdminProductTagList>(this.base(), { params });
	}

	/** Every tag's id and name, for the boxes that pick tags. */
	options(): Observable<ProductTagOption[]> {
		return this.http.get<ProductTagOption[]>(this.base('/options'));
	}

	get(id: string): Observable<AdminProductTagRow> {
		return this.http.get<AdminProductTagRow>(this.base(`/${encodeURIComponent(id)}`));
	}

	/** Adds a tag (`id` null), or saves over the version the form was opened on. */
	save(id: string | null, body: ProductTagWrite): Observable<ProductTag> {
		return this.http.post<ProductTag>(this.base(id ? `/${encodeURIComponent(id)}` : ''), body);
	}

	/** Its refusal is shown by the page, which names what still uses the tag and opens it. */
	remove(id: string): Observable<ProductTagRemoved> {
		return this.http.delete<ProductTagRemoved>(this.base(`/${encodeURIComponent(id)}`), {
			context: new HttpContext().set(QUIET_ERRORS, true),
		});
	}
}
