import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable, map } from 'rxjs';

import { Params } from '@data-access/interfaces/core.interface';
import { FaqScope, IFaqModel } from '@data-access/interfaces/faq.interface';

import { environment } from '../../../../public/environments/environment';

@Injectable({
	providedIn: 'root',
})
export class FaqService {
	private http = inject(HttpClient);

	getFaqs(payload?: Params): Observable<IFaqModel> {
		return this.http
			.get<{
				items: Array<{
					id: string;
					question: { en: string; bn?: string };
					answer: { en: string; bn?: string };
					status: string;
					scope: FaqScope;
					categoryIds: string[];
					productIds: string[];
					updatedAt?: string;
				}>;
				total: number;
			}>(`${environment.apiUrl}/admin/catalog/faq`, { params: payload, withCredentials: true })
			.pipe(
				map((page) => ({
					data: page.items.map((row) => ({
						// The question's own id, never its place in the list: that moves when another one is added or deleted.
						id: row.id,
						title: row.question.en,
						description: row.answer.en,
						titleBn: row.question.bn ?? '',
						descriptionBn: row.answer.bn ?? '',
						created_by_id: false,
						status: row.status === 'live',
						scope: row.scope,
						categoryIds: row.categoryIds,
						productIds: row.productIds,
						updatedAt: row.updatedAt,
					})),
					total: page.total,
				})),
			);
	}

	/** Adds an entry, or saves one (`id`) over the copy it was made from (`updatedAt`). */
	save(row: {
		id?: string;
		updatedAt?: string;
		title: string;
		description: string;
		titleBn?: string;
		descriptionBn?: string;
		status: boolean;
		scope?: FaqScope;
		categoryIds?: string[];
		productIds?: string[];
	}) {
		const faqs = `${environment.apiUrl}/admin/catalog/faq`;
		return this.http.post(
			row.id ? `${faqs}/${encodeURIComponent(row.id)}` : faqs,
			{
				...(row.id ? { expectedUpdatedAt: row.updatedAt ?? null } : {}),
				question: { en: row.title, bn: row.titleBn || undefined },
				answer: { en: row.description, bn: row.descriptionBn || undefined },
				scope: row.scope ?? 'global',
				categoryIds: row.categoryIds ?? [],
				productIds: row.productIds ?? [],
				status: row.status ? 'live' : 'draft',
			},
			{ withCredentials: true },
		);
	}

	remove(id: string) {
		return this.http.delete(`${environment.apiUrl}/admin/catalog/faq/${encodeURIComponent(id)}`, {
			withCredentials: true,
		});
	}
}
