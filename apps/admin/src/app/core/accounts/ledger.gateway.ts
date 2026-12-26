import { HttpClient, HttpParams } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';

import { QUIET } from '../purchasing/purchasing.gateway';

import type {
	AccountGroup,
	AccountGroupWrite,
	AccountStatement,
	ChartOfAccounts,
	GstReturnFiling,
	GstReturnFilingTakeBack,
	GstReturnFilingWrite,
	JournalVoucher,
	JournalVoucherWrite,
	Ledger,
	LedgerWrite,
	OldDayRow,
	OldDaySignOffWrite,
	PeriodCheck,
	PeriodGrid,
	PeriodLock,
	PeriodLockWrite,
	TrialBalanceView,
	VoucherKind,
	VoucherDetail,
	VoucherDraft,
	VoucherDraftWrite,
	VoucherEdit,
	VoucherHistory,
	VoucherPage,
	VoucherReverse,
	VoucherTaxRate,
	VouchersBeforeBooks,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const LEDGER_KEYS = {
	chart: ['accounts', 'chart'] as const,
	balances: (on: string) => ['accounts', 'balances', on] as const,
	trialBalance: (on: string) => ['accounts', 'trial-balance', on] as const,
	statement: (id: string) => ['accounts', 'statement', id] as const,
	vouchers: ['accounts', 'vouchers'] as const,
	voucher: (id: string) => ['accounts', 'voucher', id] as const,
	history: (id: string) => ['accounts', 'voucher', id, 'history'] as const,
	taxRate: (id: string, date: string) => ['accounts', 'voucher', id, 'tax-rate', date] as const,
	drafts: ['accounts', 'drafts'] as const,
	beforeBooks: (page: number) => ['accounts', 'before-books', page] as const,
	oldDays: ['accounts', 'old-days'] as const,
	draft: (id: string) => ['accounts', 'draft', id] as const,
	periods: ['accounts', 'periods'] as const,
	checks: (month: string) => ['accounts', 'periods', 'checks', month] as const,
};

/** Accounts › Ledgers, Vouchers, Periods and locks (accounts brief Q1–Q3, T1–T2). */
@Injectable({ providedIn: 'root' })
export class LedgerGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/accounts${path}`;

	chart(): Observable<ChartOfAccounts> {
		return this.http.get<ChartOfAccounts>(this.api('/chart'));
	}
	balances(on: string): Observable<Record<string, number>> {
		return this.http.get<Record<string, number>>(this.api('/balances'), { params: { on } });
	}
	/** V-18: a trial balance's figures as at a day: the year's, and on a year's last day before its closing. */
	trialBalance(on: string): Observable<TrialBalanceView> {
		return this.http.get<TrialBalanceView>(this.api('/trial-balance'), { params: { on } });
	}
	addGroup(write: AccountGroupWrite): Observable<AccountGroup> {
		return this.http.post<AccountGroup>(this.api('/chart/groups'), write, QUIET);
	}
	addLedger(write: LedgerWrite): Observable<Ledger> {
		return this.http.post<Ledger>(this.api('/chart/ledgers'), write, QUIET);
	}
	saveLedger(id: string, write: LedgerWrite): Observable<Ledger> {
		return this.http.put<Ledger>(this.api(`/chart/ledgers/${encodeURIComponent(id)}`), write, QUIET);
	}
	statement(id: string, from: string, to: string, locationIds: string[]): Observable<AccountStatement> {
		let params = new HttpParams().set('from', from).set('to', to);
		for (const loc of locationIds) params = params.append('locationIds', loc);
		return this.http.get<AccountStatement>(this.api(`/ledgers/${encodeURIComponent(id)}/statement`), { params });
	}
	vouchers(q: {
		from: string;
		to: string;
		kinds: VoucherKind[];
		search: string;
		page: number;
	}): Observable<VoucherPage> {
		let params = new HttpParams().set('from', q.from).set('to', q.to).set('page', q.page).set('search', q.search);
		for (const kind of q.kinds) params = params.append('kinds', kind);
		return this.http.get<VoucherPage>(this.api('/vouchers'), { params });
	}
	voucher(id: string): Observable<VoucherDetail> {
		return this.http.get<VoucherDetail>(this.api(`/vouchers/${encodeURIComponent(id)}`));
	}
	/** V-14: the entries dated before the books start that still stand, and the day the books start. */
	vouchersBeforeBooks(page: number): Observable<VouchersBeforeBooks> {
		return this.http.get<VouchersBeforeBooks>(this.api('/vouchers/before-books'), { ...QUIET, params: { page } });
	}
	/** What was saved before the date rules on a day they refuse, signed off or not. */
	oldDays(): Observable<OldDayRow[]> {
		return this.http.get<OldDayRow[]>(this.api('/old-days'), QUIET);
	}
	/** Signs one off with its reason; answers the list as it then is. */
	signOffOldDay(body: OldDaySignOffWrite): Observable<OldDayRow[]> {
		return this.http.post<OldDayRow[]>(this.api('/old-days/sign-off'), body, QUIET);
	}
	drafts(): Observable<VoucherDraft[]> {
		return this.http.get<VoucherDraft[]>(this.api('/vouchers/drafts'));
	}
	draft(id: string): Observable<VoucherDraft> {
		return this.http.get<VoucherDraft>(this.api(`/vouchers/drafts/${encodeURIComponent(id)}`));
	}
	saveDraft(id: string | null, write: VoucherDraftWrite): Observable<VoucherDraft> {
		return id
			? this.http.put<VoucherDraft>(this.api(`/vouchers/drafts/${encodeURIComponent(id)}`), write, QUIET)
			: this.http.post<VoucherDraft>(this.api('/vouchers/drafts'), write, QUIET);
	}
	deleteDraft(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`/vouchers/drafts/${encodeURIComponent(id)}`), QUIET);
	}
	post(write: JournalVoucherWrite): Observable<JournalVoucher> {
		return this.http.post<JournalVoucher>(this.api('/vouchers'), write, QUIET);
	}
	/** E1: a posted voucher edited into its next version (same number, with a reason). */
	edit(id: string, write: VoucherEdit): Observable<JournalVoucher> {
		return this.http.put<JournalVoucher>(this.api(`/vouchers/${encodeURIComponent(id)}`), write, QUIET);
	}
	/** D5: every version and step of a voucher, read beneath it. */
	history(id: string): Observable<VoucherHistory> {
		return this.http.get<VoucherHistory>(this.api(`/vouchers/${encodeURIComponent(id)}/history`));
	}
	/** B6-ED3: the GST rate an entry's tax lines are worked out at on Edit, for the date typed. */
	taxRate(id: string, date: string): Observable<VoucherTaxRate> {
		return this.http.get<VoucherTaxRate>(this.api(`/vouchers/${encodeURIComponent(id)}/tax-rate`), {
			params: { date },
		});
	}
	reverse(id: string, write: VoucherReverse): Observable<JournalVoucher> {
		return this.http.post<JournalVoucher>(this.api(`/vouchers/${encodeURIComponent(id)}/reverse`), write, QUIET);
	}
	periods(): Observable<PeriodGrid> {
		return this.http.get<PeriodGrid>(this.api('/periods'));
	}
	markFiled(write: GstReturnFilingWrite): Observable<GstReturnFiling> {
		return this.http.post<GstReturnFiling>(this.api('/gst-filings'), write, QUIET);
	}
	/** A filing marked by mistake, taken back by an Administrator with a reason; its months open again. */
	takeBackFiling(write: GstReturnFilingTakeBack): Observable<{ takenBack: true }> {
		return this.http.post<{ takenBack: true }>(this.api('/gst-filings/take-back'), write, QUIET);
	}
	periodChecks(month: string): Observable<PeriodCheck[]> {
		return this.http.get<PeriodCheck[]>(this.api('/periods/checks'), { params: { month } });
	}
	lock(write: PeriodLockWrite): Observable<PeriodLock[]> {
		return this.http.post<PeriodLock[]>(this.api('/periods'), write, QUIET);
	}
}
