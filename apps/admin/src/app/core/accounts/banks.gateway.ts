import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	BankAccount,
	BankAccountChoices,
	BankAccountList,
	BankAccountRow,
	BankAccountWrite,
	BankImport,
	BankLayout,
	BankLayoutWrite,
	BankLine,
	BankLineLink,
	BankLinePage,
	BankLineQuery,
	BankTransferWrite,
	BookEntry,
	Brs,
	DraftConfirm,
	DraftsConfirm,
	IfscLookup,
	JournalVoucher,
	LocationBanksWrite,
	MatchRule,
	MatchRuleSave,
	ReconcilePeriod,
	ReconcileQuery,
	ReconcileView,
	StatementPreview,
	StatementPreviewWrite,
	StatementSaveWrite,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The page says why it was refused in its own place (it may offer another day first), so no general message is shown. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const BANK_KEYS = {
	all: ['banks'] as const,
	list: ['banks', 'list'] as const,
	/** The same route as the list, read by the Settings pages for an account's name only. */
	choices: ['banks', 'choices'] as const,
	one: (id: string) => ['banks', 'one', id] as const,
	layouts: ['banks', 'layouts'] as const,
	lines: (id: string, query: Partial<BankLineQuery>) => ['banks', 'lines', id, query] as const,
	reconcile: (id: string, query: ReconcileQuery) => ['banks', 'reconcile', id, query] as const,
	entries: (id: string, q: string) => ['banks', 'entries', id, q] as const,
	rules: ['banks', 'rules'] as const,
	brs: (id: string, asAt: string) => ['banks', 'brs', id, asAt] as const,
};

/** The admin repeats the contract's chips (a spec holds them equal). */
export const BANK_CHIPS = ['all', 'current', 'credit', 'deposits'] as const;

/** Bank accounts (accounts brief BA1–BA3). */
@Injectable({ providedIn: 'root' })
export class BanksGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/banks${path}`;

	list(): Observable<BankAccountList> {
		return this.http.get<BankAccountList>(this.api());
	}

	/** The accounts to choose from on a Settings page: someone who does not see the books is given names only. */
	choices(): Observable<BankAccountChoices> {
		return this.http.get<BankAccountChoices>(this.api());
	}

	one(id: string): Observable<BankAccountRow> {
		return this.http.get<BankAccountRow>(this.api(`/${encodeURIComponent(id)}`));
	}

	ifsc(code: string): Observable<IfscLookup> {
		return this.http.get<IfscLookup>(this.api('/ifsc'), { params: { code } });
	}

	add(write: BankAccountWrite): Observable<BankAccount> {
		return this.http.post<BankAccount>(this.api(), write);
	}

	edit(id: string, write: BankAccountWrite & { version: number }): Observable<BankAccount> {
		return this.http.put<BankAccount>(this.api(`/${encodeURIComponent(id)}`), write);
	}

	/** Brief 26 B6: money moved between two bank accounts, posted as one contra. */
	transfer(write: BankTransferWrite): Observable<JournalVoucher> {
		return this.http.post<JournalVoucher>(this.api('/transfer'), write, QUIET);
	}

	/** B7: the bank accounts ticked and unticked at the location (from its form). */
	linkLocation(locationId: string, body: LocationBanksWrite): Observable<BankAccount[]> {
		return this.http.put<BankAccount[]>(this.api(`/location/${encodeURIComponent(locationId)}`), body, QUIET);
	}

	layouts(): Observable<BankLayout[]> {
		return this.http.get<BankLayout[]>(this.api('/layouts'));
	}

	saveLayout(write: BankLayoutWrite): Observable<BankLayout> {
		return this.http.put<BankLayout>(this.api('/layouts'), write, QUIET);
	}

	preview(id: string, write: StatementPreviewWrite): Observable<StatementPreview> {
		return this.http.post<StatementPreview>(this.api(`/${encodeURIComponent(id)}/lines/preview`), write);
	}

	saveLines(id: string, write: StatementSaveWrite): Observable<BankImport> {
		return this.http.post<BankImport>(this.api(`/${encodeURIComponent(id)}/lines`), write);
	}

	lines(id: string, query: Partial<BankLineQuery>): Observable<BankLinePage> {
		return this.http.get<BankLinePage>(this.api(`/${encodeURIComponent(id)}/lines`), { params: { ...query } });
	}

	reconcile(id: string, query: ReconcileQuery): Observable<ReconcileView> {
		return this.http.get<ReconcileView>(this.api(`/${encodeURIComponent(id)}/reconcile`), { params: { ...query } });
	}

	acceptSure(id: string, period: ReconcilePeriod): Observable<{ accepted: number }> {
		return this.http.post<{ accepted: number }>(
			this.api(`/${encodeURIComponent(id)}/reconcile/accept-sure`),
			period,
		);
	}

	accept(id: string, lineId: string, period: ReconcilePeriod): Observable<BankLine> {
		return this.http.post<BankLine>(this.line(id, lineId, 'accept'), period);
	}

	/** Refunds brief D1: post a line's draft entry, as drafted (`lines` null) or as edited, and match the line. */
	confirmDraft(id: string, lineId: string, write: DraftConfirm): Observable<BankLine> {
		return this.http.post<BankLine>(this.line(id, lineId, 'confirm'), write);
	}

	/** D2: the drafts ticked in the list, each confirmed as drafted. */
	confirmDrafts(id: string, write: DraftsConfirm): Observable<{ confirmed: number }> {
		return this.http.post<{ confirmed: number }>(
			this.api(`/${encodeURIComponent(id)}/reconcile/confirm-drafts`),
			write,
		);
	}

	reject(id: string, lineId: string, period: ReconcilePeriod): Observable<BankLine> {
		return this.http.post<BankLine>(this.line(id, lineId, 'reject'), period);
	}

	/**
	 * BA8: link a line to entries; or, for money going out, make the entry of money paid to a gateway (revision 8, E5). A
	 * suggestion the line has in the period is turned down in the same save (`instead`).
	 */
	link(id: string, lineId: string, write: BankLineLink): Observable<BankLine> {
		return this.http.post<BankLine>(this.line(id, lineId, 'link'), write);
	}

	unmatch(id: string, lineId: string): Observable<BankLine> {
		return this.http.post<BankLine>(this.line(id, lineId, 'unmatch'), {});
	}

	entries(id: string, q: string): Observable<BookEntry[]> {
		return this.http.get<BookEntry[]>(this.api(`/${encodeURIComponent(id)}/reconcile/entries`), { params: { q } });
	}

	rules(): Observable<MatchRule[]> {
		return this.http.get<MatchRule[]>(this.api('/matching-rules'));
	}

	saveRule(write: MatchRuleSave): Observable<MatchRule> {
		return this.http.put<MatchRule>(this.api('/matching-rules'), write, QUIET);
	}

	brs(id: string, asAt: string): Observable<Brs> {
		return this.http.get<Brs>(this.api(`/${encodeURIComponent(id)}/brs`), { params: { asAt } });
	}

	private line(id: string, lineId: string, action: string): string {
		return this.api(`/${encodeURIComponent(id)}/lines/${encodeURIComponent(lineId)}/${action}`);
	}
}
