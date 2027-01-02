import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import { QUIET } from '../purchasing/purchasing.gateway';

import type {
	AssetFirstMonthChoice,
	AssetFirstMonthWrite,
	BooksStartState,
	CompanyNamesOverTime,
	CompanyProfile,
	CompanyProfileWrite,
	DetailChange,
	FeatureKey,
	FeatureRow,
	FeatureSwitches,
	GstRegistration,
	GstRegistrationUpdate,
	GstRegistrationWrite,
	RegistrationChecks,
	RegistrationChecksQuery,
	TurnoverStatus,
	YearTurnover,
	YearTurnoverWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** Query keys: a save refreshes every screen that shows what it changed. */
export const COMPANY_KEYS = {
	profile: ['company', 'profile'] as const,
	names: ['company', 'profile', 'names'] as const,
	registrations: ['company', 'registrations'] as const,
	registrationChecks: (asked: RegistrationChecksQuery | null) => ['company', 'registration-checks', asked] as const,
	features: ['company', 'features'] as const,
	booksStart: ['company', 'profile', 'books-start'] as const,
	turnover: ['company', 'profile', 'turnover'] as const,
};

/**
 * Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2; owner-approved
 * 2026-11-23). Reading needs Settings access; the API refuses saves without company.edit.
 */
@Injectable({ providedIn: 'root' })
export class CompanyGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/company${path}`;

	profile(): Observable<CompanyProfile> {
		return this.http.get<CompanyProfile>(this.api(''));
	}
	/** `change`: what kind of change a new name or PAN is, once papers carry the old one. */
	saveProfile(
		profile: CompanyProfileWrite,
		expectedUpdatedAt: string | null,
		change: DetailChange | null = null,
	): Observable<CompanyProfile> {
		const body = { profile, expectedUpdatedAt, ...(change ? { change } : {}) };
		return this.http.put<CompanyProfile>(this.api(''), body, QUIET);
	}
	/** The earlier names, and one that holds from a day to come. */
	names(): Observable<CompanyNamesOverTime> {
		return this.http.get<CompanyNamesOverTime>(this.api('/names'));
	}
	undoNames(rowId: string, expectedUpdatedAt: string | null): Observable<CompanyProfile> {
		const path = `/names/${encodeURIComponent(rowId)}/undo`;
		return this.http.post<CompanyProfile>(this.api(path), { expectedUpdatedAt }, QUIET);
	}
	/** The first save, which sets up the books from the templates the kind unlocks: both in one step, or neither. */
	saveWithBooks(
		profile: CompanyProfileWrite,
		expectedUpdatedAt: string | null,
		change: DetailChange | null = null,
	): Observable<CompanyProfile> {
		const body = { profile, expectedUpdatedAt, ...(change ? { change } : {}) };
		return this.http.put<CompanyProfile>(this.api('/with-books'), body, QUIET);
	}
	/** The day the books start: as set, or the one the books themselves give, and whether a person confirmed it. */
	booksStart(): Observable<BooksStartState> {
		return this.http.get<BooksStartState>(this.api('/books-start'));
	}
	confirmBooksStart(booksStartOn: string, expectedUpdatedAt: string | null): Observable<BooksStartState> {
		return this.http.put<BooksStartState>(this.api('/books-start'), { booksStartOn, expectedUpdatedAt }, QUIET);
	}
	/** SA-02: each year's turnover for the whole PAN, and which year today's TDS reads. */
	turnover(): Observable<TurnoverStatus> {
		return this.http.get<TurnoverStatus>(this.api('/turnover'));
	}
	confirmTurnover(write: YearTurnoverWrite): Observable<YearTurnover[]> {
		return this.http.put<YearTurnover[]>(this.api('/turnover'), write, QUIET);
	}
	/** How an asset's first month of use is depreciated, for the assets put to use from a day on. */
	saveAssetFirstMonth(write: AssetFirstMonthWrite): Observable<AssetFirstMonthChoice[]> {
		return this.http.put<AssetFirstMonthChoice[]>(this.api('/asset-first-month'), write, QUIET);
	}
	registrations(): Observable<GstRegistration[]> {
		return this.http.get<GstRegistration[]>(this.api('/registrations'));
	}
	/** SA-18: what a turnover sets for a GSTIN's State on a day, by the limits the company has installed. */
	registrationChecks({ turnover, state, day }: RegistrationChecksQuery): Observable<RegistrationChecks> {
		return this.http.get<RegistrationChecks>(this.api('/registration-checks'), {
			...QUIET,
			params: { turnover, day, ...(state ? { state } : {}) },
		});
	}
	addRegistration(body: GstRegistrationWrite): Observable<GstRegistration> {
		return this.http.post<GstRegistration>(this.api('/registrations'), body, QUIET);
	}
	saveRegistration(id: string, body: GstRegistrationUpdate): Observable<GstRegistration> {
		return this.http.put<GstRegistration>(this.api(`/registrations/${encodeURIComponent(id)}`), body, QUIET);
	}
	features(): Observable<{ rows: FeatureRow[]; updatedAt: string | null }> {
		return this.http.get<{ rows: FeatureRow[]; updatedAt: string | null }>(this.api('/features'));
	}
	saveFeatures(
		on: Partial<Record<FeatureKey, boolean>>,
		expectedUpdatedAt: string | null,
	): Observable<FeatureSwitches> {
		return this.http.put<FeatureSwitches>(this.api('/features'), { on, expectedUpdatedAt }, QUIET);
	}
}
