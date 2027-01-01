import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	FileImportAnswer,
	FileImportColumns,
	FileImportParts,
	FileImportRows,
	FileImportRowsShown,
	FileImportView,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The bars, the list of marked rows and the pop-up say what went wrong, in their own words. */
const quiet = () => ({ context: new HttpContext().set(QUIET_ERRORS, true) });

export const FILE_IMPORT_KEYS = {
	mine: ['file-imports', 'mine'] as const,
	rows: (id: string) => ['file-imports', id, 'rows'] as const,
};

/** A file of any size that is brought in, whatever its kind. It is begun at the route of the record it is for. */
@Injectable({ providedIn: 'root' })
export class FileImportsGateway {
	private readonly http = inject(HttpClient);
	private readonly all = `${runtimeConfig.apiUrl}/admin/file-imports`;
	private readonly one = (id: string, rest = '') => `${this.all}/${encodeURIComponent(id)}${rest}`;

	/** Those the signed-in person began that aren't over, and what ended a short while ago. */
	mine(): Observable<FileImportView[]> {
		return this.http.get<FileImportView[]>(this.all, quiet());
	}
	view(id: string): Observable<FileImportView> {
		return this.http.get<FileImportView>(this.one(id), quiet());
	}
	rows(id: string, page: number, show: FileImportRowsShown): Observable<FileImportRows> {
		return this.http.get<FileImportRows>(this.one(id, '/rows'), { params: { page, show }, ...quiet() });
	}
	/** The parts that have arrived, and a signed address for each of these. */
	parts(id: string, numbers: readonly number[]): Observable<FileImportParts> {
		return this.http.post<FileImportParts>(this.one(id, '/parts'), { numbers }, quiet());
	}
	fileFinished(id: string): Observable<FileImportView> {
		return this.http.post<FileImportView>(this.one(id, '/file-finished'), {}, quiet());
	}
	pickColumns(id: string, columns: FileImportColumns['columns']): Observable<FileImportView> {
		return this.http.post<FileImportView>(this.one(id, '/columns'), { columns }, quiet());
	}
	answer(id: string, row: number, says: FileImportAnswer['says']): Observable<FileImportView> {
		return this.http.post<FileImportView>(this.one(id, `/rows/${row}/answer`), { says }, quiet());
	}
	/** Also "Try again" after a refused last step. */
	bringIn(id: string, choices: number): Observable<FileImportView> {
		return this.http.post<FileImportView>(this.one(id, '/bring-in'), { choices }, quiet());
	}
	chooseAgain(id: string): Observable<FileImportView> {
		return this.http.post<FileImportView>(this.one(id, '/choose-again'), {}, quiet());
	}
	giveUp(id: string): Observable<FileImportView> {
		return this.http.post<FileImportView>(this.one(id, '/give-up'), {}, quiet());
	}
}
