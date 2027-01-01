import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { Observable } from 'rxjs';

import { environment } from '../../../../public/environments/environment';

import type { AddonTemplateWrite } from '@saha-textile/contracts';

/** A template as the list reads it, with the time it was last saved. */
export type AddonTemplateRow = Omit<AddonTemplateWrite, 'expectedUpdatedAt'> & { updatedAt?: string };

@Injectable({ providedIn: 'root' })
export class AddonTemplateService {
	private http = inject(HttpClient);

	list(): Observable<AddonTemplateRow[]> {
		return this.http.get<AddonTemplateRow[]>(`${environment.apiUrl}/admin/catalog/addon-templates`);
	}

	save(row: AddonTemplateWrite): Observable<AddonTemplateRow> {
		return this.http.post<AddonTemplateRow>(`${environment.apiUrl}/admin/catalog/addon-templates`, row);
	}

	remove(code: string): Observable<void> {
		return this.http.delete<void>(
			`${environment.apiUrl}/admin/catalog/addon-templates/${encodeURIComponent(code)}`,
		);
	}
}
