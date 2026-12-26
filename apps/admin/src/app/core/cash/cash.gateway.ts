import { HttpClient, HttpContext } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';

import type {
	CashChoices,
	CashCountWrite,
	CashMoveReceiveWrite,
	CashMoveRequest,
	CashMoveWrite,
	CashOverLimitChoices,
	CashOverLimitChoicesQuery,
	CashSettingsView,
	CashSettingsWrite,
	CashSettleWrite,
	CashSheetList,
	CashSheetListQuery,
	CashSheetView,
	ClaimDecisionWrite,
	ClaimList,
	ClaimListQuery,
	CloseCountResult,
	ExpenseClaim,
	ExpenseClaimWrite,
	OpenSheetWrite,
	PettyCheck,
	PettyExpense,
	PettyExpenseWrite,
	PettyList,
	PettyListQuery,
	RefillPreview,
	RefillWrite,
	TodaysSheet,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** The page says why it was refused in its own place (it may offer another day first), so no general message is shown. */
const QUIET = { context: new HttpContext().set(QUIET_ERRORS, true) };

export const CASH_KEYS = {
	all: ['cash'] as const,
	settings: ['cash', 'settings'] as const,
	choices: ['cash', 'choices'] as const,
	today: (boxId: string | null) => ['cash', 'today', boxId] as const,
	sheet: (id: string) => ['cash', 'sheet', id] as const,
	sheets: (query: Partial<CashSheetListQuery>) => ['cash', 'sheets', query] as const,
	petty: (query: Partial<PettyListQuery>) => ['cash', 'petty', query] as const,
	claims: (query: Partial<ClaimListQuery>) => ['cash', 'claims', query] as const,
	claim: (id: string) => ['cash', 'claim', id] as const,
};

/** Cash (accounts brief O1–O14): boxes, sheets, counts, moves, settlements, petty expenses, refills and claims. */
@Injectable({ providedIn: 'root' })
export class CashGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path: string) => `${runtimeConfig.apiUrl}/admin/cash/${path}`;
	private readonly id = (value: string) => encodeURIComponent(value);

	settings(): Observable<CashSettingsView> {
		return this.http.get<CashSettingsView>(this.api('settings'));
	}

	saveSettings(write: CashSettingsWrite): Observable<CashSettingsView> {
		return this.http.put<CashSettingsView>(this.api('settings'), write);
	}

	choices(): Observable<CashChoices> {
		return this.http.get<CashChoices>(this.api('choices'));
	}

	/** Brief 26 B5: the receiving location confirms what arrived of a cash move. */
	receive(id: string, write: CashMoveReceiveWrite): Observable<CashMoveRequest> {
		return this.http.post<CashMoveRequest>(this.api(`moves/${this.id(id)}/receive`), write);
	}

	today(boxId: string | null): Observable<TodaysSheet> {
		return this.http.get<TodaysSheet>(this.api('today'), { params: boxId ? { boxId } : {} });
	}

	open(write: OpenSheetWrite): Observable<CashSheetView> {
		return this.http.post<CashSheetView>(this.api('sheets'), write);
	}

	sheet(id: string): Observable<CashSheetView> {
		return this.http.get<CashSheetView>(this.api(`sheets/${this.id(id)}`));
	}

	sheets(query: Partial<CashSheetListQuery>): Observable<CashSheetList> {
		return this.http.get<CashSheetList>(this.api('sheets'), { params: { ...query } });
	}

	count(id: string, write: CashCountWrite): Observable<CloseCountResult> {
		return this.http.post<CloseCountResult>(this.api(`sheets/${this.id(id)}/count`), write);
	}

	submitDifference(id: string): Observable<CashSheetView> {
		return this.http.post<CashSheetView>(this.api(`sheets/${this.id(id)}/submit-difference`), { confirm: true });
	}

	move(id: string, write: CashMoveWrite): Observable<CashSheetView> {
		return this.http.post<CashSheetView>(this.api(`sheets/${this.id(id)}/moves`), write);
	}

	settle(id: string, write: CashSettleWrite): Observable<CashSheetView> {
		return this.http.post<CashSheetView>(this.api(`sheets/${this.id(id)}/settle`), write, QUIET);
	}

	/** `of`: the head and the bill's date a GST bill is asked about. */
	pettyCheck(
		boxId: string,
		paidTo: string,
		amountPaise: number,
		of: { headLedgerId?: string; billDate?: string } = {},
	): Observable<PettyCheck> {
		return this.http.get<PettyCheck>(this.api('petty/check'), {
			params: { boxId, paidTo, amountPaise: String(amountPaise), ...of },
		});
	}

	/** What a payment in cash above the limit of its day may be answered with. */
	overLimitChoices(query: CashOverLimitChoicesQuery): Observable<CashOverLimitChoices> {
		return this.http.get<CashOverLimitChoices>(this.api('over-limit'), { params: { ...query } });
	}

	pay(write: PettyExpenseWrite): Observable<PettyExpense> {
		return this.http.post<PettyExpense>(this.api('petty'), write);
	}

	petty(query: Partial<PettyListQuery>): Observable<PettyList> {
		return this.http.get<PettyList>(this.api('petty'), { params: { ...query } });
	}

	refillPreview(boxId: string): Observable<RefillPreview> {
		return this.http.get<RefillPreview>(this.api(`boxes/${this.id(boxId)}/refill`));
	}

	refill(boxId: string, write: RefillWrite): Observable<RefillPreview> {
		return this.http.post<RefillPreview>(this.api(`boxes/${this.id(boxId)}/refill`), write);
	}

	claims(query: Partial<ClaimListQuery>): Observable<ClaimList> {
		return this.http.get<ClaimList>(this.api('claims'), { params: { ...query } });
	}

	claim(id: string): Observable<ExpenseClaim & { locationName: string }> {
		return this.http.get<ExpenseClaim & { locationName: string }>(this.api(`claims/${this.id(id)}`));
	}

	createClaim(write: ExpenseClaimWrite): Observable<ExpenseClaim> {
		return this.http.post<ExpenseClaim>(this.api('claims'), write);
	}

	decide(id: string, write: ClaimDecisionWrite): Observable<ExpenseClaim> {
		return this.http.post<ExpenseClaim>(this.api(`claims/${this.id(id)}/decide`), write);
	}
}
