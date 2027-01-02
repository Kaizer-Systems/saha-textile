import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import { QUIET } from '../purchasing/purchasing.gateway';

import type {
	AutomaticEDocPath,
	EDocCall,
	EWayBillActions,
	EWayBillEnding,
	EWayBillActionsQuery,
	EWayBillCancelWrite,
	EWayBillExtendWrite,
	EWayBillPartBWrite,
	EDocKeysWrite,
	EDocSettings,
	EDocSettingsWrite,
	EDocument,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export interface EDocSettingsView {
	gstin: string | null;
	settings: EDocSettings | null;
	/** The turnover above which e-invoices are asked for today and the first year that counts (RS-LIMITS, RS-YEARS). */
	eInvoiceLimit: { limitINR: number; since: string } | null;
	keysAvailable: boolean;
}

export const EDOC_KEYS = {
	settings: ['edocs', 'settings'] as const,
	documents: (kind: string) => ['edocs', 'documents', kind] as const,
	activity: ['edocs', 'activity'] as const,
	/** E-way bill actions brief (EW1): an order's or transfer's e-way bill and what can be done with it. */
	ewbActions: (query: EWayBillActionsQuery) => ['edocs', 'ewb-actions', query] as const,
	/** EW5: bills ending soon whose goods are still on their way. */
	ewbEnding: ['edocs', 'ewb-ending'] as const,
};

/** Settings › E-invoice and e-way bill, its lists and activity (accounts brief addendum 2, AE1–AE9). */
@Injectable({ providedIn: 'root' })
export class EDocsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/edocs${path}`;

	settings(): Observable<EDocSettingsView> {
		return this.http.get<EDocSettingsView>(this.api('/settings'));
	}
	saveSettings(settings: EDocSettingsWrite, expectedUpdatedAt: string | null): Observable<EDocSettingsView> {
		return this.http.put<EDocSettingsView>(this.api('/settings'), { settings, expectedUpdatedAt }, QUIET);
	}
	saveKeys(keys: EDocKeysWrite): Observable<EDocSettingsView> {
		return this.http.put<EDocSettingsView>(this.api('/keys'), keys, QUIET);
	}
	removeKeys(path: AutomaticEDocPath): Observable<EDocSettingsView> {
		return this.http.delete<EDocSettingsView>(this.api(`/keys/${path}`), QUIET);
	}
	test(path: AutomaticEDocPath): Observable<EDocSettingsView> {
		return this.http.post<EDocSettingsView>(this.api(`/keys/${path}/test`), {}, QUIET);
	}
	documents(query: {
		kind: 'eInvoice' | 'eWayBill';
		status?: string;
		/** E-way bills: current, endsSoon or ended. */
		validity?: string;
		from?: string;
		to?: string;
		q?: string;
		page: number;
	}): Observable<{ rows: EDocument[]; total: number }> {
		const params: Record<string, string> = { kind: query.kind, page: String(query.page) };
		for (const key of ['status', 'validity', 'from', 'to', 'q'] as const)
			if (query[key]) params[key] = String(query[key]);
		return this.http.get<{ rows: EDocument[]; total: number }>(this.api('/documents'), { params });
	}
	/** EW1: null when the order or transfer has no active e-way bill. */
	eWayBillActions(query: EWayBillActionsQuery): Observable<EWayBillActions | null> {
		const params: Record<string, string> = query.orderId
			? { orderId: query.orderId }
			: { transferId: query.transferId as string };
		return this.http.get<EWayBillActions | null>(this.api('/e-way-bills/actions'), { params });
	}
	eWayBillsEnding(): Observable<EWayBillEnding[]> {
		return this.http.get<EWayBillEnding[]>(this.api('/e-way-bills/ending'));
	}
	/** EW2–EW4: each pop-up explains its own refusals, so these calls stay quiet. */
	updatePartB(id: string, write: Partial<EWayBillPartBWrite>): Observable<EWayBillActions> {
		return this.http.post<EWayBillActions>(this.api(`/${encodeURIComponent(id)}/e-way-bill/part-b`), write, QUIET);
	}
	extendEWayBill(id: string, write: Partial<EWayBillExtendWrite>): Observable<EWayBillActions> {
		return this.http.post<EWayBillActions>(this.api(`/${encodeURIComponent(id)}/e-way-bill/extend`), write, QUIET);
	}
	cancelEWayBill(id: string, write: Partial<EWayBillCancelWrite>): Observable<EWayBillActions> {
		return this.http.post<EWayBillActions>(this.api(`/${encodeURIComponent(id)}/e-way-bill/cancel`), write, QUIET);
	}
	activity(page: number): Observable<{ rows: EDocCall[]; total: number }> {
		return this.http.get<{ rows: EDocCall[]; total: number }>(this.api('/activity'), {
			params: { page: String(page) },
		});
	}
}
