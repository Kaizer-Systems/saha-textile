import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import type {
	AgeingSide,
	CustomerMoneyReport,
	AuditReport,
	AuditReportQuery,
	CaroStockReport,
	CashFlow,
	CashPaidOverLimitReport,
	Clause35Report,
	FinancialStatement,
	OutstandingAgeing,
	PeriodQuery,
	Ratios,
	SmallSupplierDues,
	PlByLocation,
	PlByLocationFileQuery,
	PlByLocationQuery,
	ReportCatalogue,
	ReportDefinition,
	ReportDefinitionWriteInput,
	ReportRunInput,
	ReportTable,
	StatementFileFormat,
	StatutoryDues,
	StatementFileQuery,
	StatementKind,
	StatementQuery,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const REPORT_KEYS = {
	all: ['reports'] as const,
	statement: (kind: StatementKind, query: StatementQuery) => ['reports', 'statement', kind, query] as const,
	plByLocation: (query: PlByLocationQuery) => ['reports', 'pl-by-location', query] as const,
	catalogue: ['reports', 'catalogue'] as const,
	saved: ['reports', 'saved'] as const,
	one: (id: string) => ['reports', 'saved', id] as const,
	run: (run: ReportRunInput) => ['reports', 'run', run] as const,
	ageing: (side: AgeingSide) => ['reports', 'ageing', side] as const,
	customerMoney: ['reports', 'customer-money'] as const,
	cashFlow: (query: PeriodQuery) => ['reports', 'cash-flow', query] as const,
	ratios: (query: PeriodQuery) => ['reports', 'ratios', query] as const,
	caroStock: (query: PeriodQuery & { locationId?: string }) => ['reports', 'caro-stock', query] as const,
	audit: (query: Partial<AuditReportQuery>) => ['reports', 'audit', query] as const,
	statutoryDues: (within: number) => ['reports', 'statutory-dues', within] as const,
	form3cd: (year: string) => ['reports', 'form-3cd-quantities', year] as const,
	cashPaidOverLimit: (year: string) => ['reports', 'cash-paid-over-limit', year] as const,
	smallSupplierDues: (year: string) => ['reports', 'small-supplier-dues', year] as const,
};

/** Reports (accounts brief U, V): statements, the builder and saved reports. */
@Injectable({ providedIn: 'root' })
export class ReportsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/accounts/reports/${path}`;

	statement(kind: StatementKind, query: StatementQuery): Observable<FinancialStatement> {
		return this.http.get<FinancialStatement>(this.api(`statements/${kind}`), { params: { ...query } });
	}

	plByLocation(query: PlByLocationQuery): Observable<PlByLocation> {
		return this.http.get<PlByLocation>(this.api('pl-by-location'), { params: { ...query } });
	}

	/** Statements brief v2: the statement as a real PDF or Excel file, made by the API. */
	statementFile(kind: StatementKind, format: StatementFileFormat, query: StatementFileQuery): Observable<Blob> {
		return this.http.get(this.api(`statements/${kind}/${format}`), { params: { ...query }, responseType: 'blob' });
	}

	plByLocationFile(format: StatementFileFormat, query: PlByLocationFileQuery): Observable<Blob> {
		return this.http.get(this.api(`pl-by-location/${format}`), { params: { ...query }, responseType: 'blob' });
	}

	/** GST, TDS and payroll payments and returns overdue, due within these days, or later. */
	statutoryDues(within: number): Observable<StatutoryDues> {
		return this.http.get<StatutoryDues>(`${runtimeConfig.apiUrl}/admin/accounts/statutory-dues`, {
			params: { within },
		});
	}

	/** Form 3CD clause 35: the quantities of goods traded in a books year (`2026-27`). */
	form3cdQuantities(year: string): Observable<Clause35Report> {
		return this.http.get<Clause35Report>(this.api('form-3cd-quantities'), { params: { year } });
	}

	/** Unpaid to micro and small suppliers when a year ended, each bill with its last legal day. */
	smallSupplierDues(year: string): Observable<SmallSupplierDues> {
		return this.http.get<SmallSupplierDues>(this.api('small-supplier-dues'), { params: { year } });
	}

	/** Cash paid to one person above the day's income-tax limit in a books year, with the answer of each payment. */
	cashPaidOverLimit(year: string): Observable<CashPaidOverLimitReport> {
		return this.http.get<CashPaidOverLimitReport>(this.api('cash-paid-over-limit'), { params: { year } });
	}

	caroStock(query: PeriodQuery & { locationId?: string }): Observable<CaroStockReport> {
		return this.http.get<CaroStockReport>(this.api('caro-stock'), { params: { ...query } });
	}

	cashFlow(query: PeriodQuery): Observable<CashFlow> {
		return this.http.get<CashFlow>(this.api('cash-flow'), { params: { ...query } });
	}

	ratios(query: PeriodQuery): Observable<Ratios> {
		return this.http.get<Ratios>(this.api('ratios'), { params: { ...query } });
	}

	ageing(side: AgeingSide): Observable<OutstandingAgeing> {
		return this.http.get<OutstandingAgeing>(this.api(`ageing/${side}`));
	}

	/** Order to Invoice brief, picture 20: every customer's money we hold, tied to the books. */
	customerMoney(): Observable<CustomerMoneyReport> {
		return this.http.get<CustomerMoneyReport>(this.api('customer-money'));
	}

	audit(query: Partial<AuditReportQuery>): Observable<AuditReport> {
		return this.http.get<AuditReport>(this.api('audit'), { params: { ...query } });
	}

	catalogue(): Observable<ReportCatalogue> {
		return this.http.get<ReportCatalogue>(this.api('catalogue'));
	}

	run(run: ReportRunInput): Observable<ReportTable> {
		return this.http.post<ReportTable>(this.api('run'), run);
	}

	saved(): Observable<ReportDefinition[]> {
		return this.http.get<ReportDefinition[]>(this.api('saved'));
	}

	one(id: string): Observable<ReportDefinition> {
		return this.http.get<ReportDefinition>(this.api(`saved/${encodeURIComponent(id)}`));
	}

	create(write: ReportDefinitionWriteInput): Observable<ReportDefinition> {
		return this.http.post<ReportDefinition>(this.api('saved'), write);
	}

	update(id: string, write: ReportDefinitionWriteInput & { version: number }): Observable<ReportDefinition> {
		return this.http.put<ReportDefinition>(this.api(`saved/${encodeURIComponent(id)}`), write);
	}

	remove(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`saved/${encodeURIComponent(id)}`));
	}
}
