import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET } from '@core/purchasing/purchasing.gateway';

import type {
	AssetCategories,
	AssetCorrectionInput,
	AssetDisposalFigures,
	AssetDisposalInput,
	AssetDisposalJournalled,
	AssetDisposalUndo,
	AssetLedgerTie,
	AssetMethodCheck,
	AssetPurchaseUndo,
	AssetSaleNoteWriteInput,
	DepreciationRun,
	DepreciationUndo,
	FixedAsset,
	FixedAssetCreateInput,
	FixedAssetEdit,
	RecurringEntry,
	RecurringEntryWriteInput,
	RecurringMissedDay,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

export const ASSET_KEYS = {
	all: ['assets'] as const,
	list: ['assets', 'list'] as const,
	categories: ['assets', 'categories'] as const,
	one: (id: string) => ['assets', 'one', id] as const,
	run: (month: string) => ['assets', 'depreciation', month] as const,
	methodCheck: ['assets', 'method-check'] as const,
	tie: (on: string) => ['assets', 'tie', on] as const,
	disposal: (id: string, write: string) => ['assets', 'disposal', id, write] as const,
	recurring: ['assets', 'recurring'] as const,
};

/** Fixed assets and depreciation (accounts brief R1–R4). */
@Injectable({ providedIn: 'root' })
export class AssetsGateway {
	private readonly http = inject(HttpClient);
	private readonly api = (path = '') => `${runtimeConfig.apiUrl}/admin/accounts/assets${path}`;

	list(): Observable<FixedAsset[]> {
		return this.http.get<FixedAsset[]>(this.api());
	}

	categories(): Observable<AssetCategories> {
		return this.http.get<AssetCategories>(this.api('/categories'));
	}

	one(id: string): Observable<FixedAsset> {
		return this.http.get<FixedAsset>(this.api(`/${encodeURIComponent(id)}`));
	}

	create(write: FixedAssetCreateInput): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(), write);
	}

	update(id: string, edit: FixedAssetEdit): Observable<FixedAsset> {
		return this.http.put<FixedAsset>(this.api(`/${encodeURIComponent(id)}`), edit);
	}

	/** Sold, scrapped or given away: posted to the books. Its refusals are worded on the page. */
	dispose(id: string, write: AssetDisposalInput): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(`/${encodeURIComponent(id)}/dispose`), write, QUIET);
	}

	/** What a disposal comes to, before it is posted. */
	disposalFigures(id: string, write: AssetDisposalInput): Observable<AssetDisposalFigures> {
		return this.http.post<AssetDisposalFigures>(
			this.api(`/${encodeURIComponent(id)}/dispose/preview`),
			write,
			QUIET,
		);
	}

	/** The hand journal that already holds a disposal marked before disposals were posted. */
	disposalJournalled(id: string, write: AssetDisposalJournalled): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(`/${encodeURIComponent(id)}/dispose/journalled`), write, QUIET);
	}

	undoDisposal(id: string, write: AssetDisposalUndo): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(`/${encodeURIComponent(id)}/dispose/undo`), write, QUIET);
	}

	/** A sold asset taken back with the credit note given to its buyer. */
	saleCreditNote(id: string, write: AssetSaleNoteWriteInput): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(`/${encodeURIComponent(id)}/dispose/credit-note`), write, QUIET);
	}

	/** An asset entered by mistake: its cost moves to the ledger it belonged to. */
	correct(id: string, write: AssetCorrectionInput): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(`/${encodeURIComponent(id)}/correct`), write, QUIET);
	}

	/** Written-down-value assets charged less than their method in earlier months. */
	methodCheck(): Observable<AssetMethodCheck> {
		return this.http.get<AssetMethodCheck>(this.api('/method-check'));
	}

	/** The register against the ledgers under Fixed assets, as at a day. */
	ledgerTie(on: string): Observable<AssetLedgerTie> {
		return this.http.get<AssetLedgerTie>(this.api('/ledger-tie'), { ...QUIET, params: { on } });
	}

	/** The purchase posted for an asset turned round; the asset leaves the register. */
	undoPurchase(id: string, write: AssetPurchaseUndo): Observable<FixedAsset> {
		return this.http.post<FixedAsset>(this.api(`/${encodeURIComponent(id)}/purchase/undo`), write, QUIET);
	}

	recurring(): Observable<RecurringEntry[]> {
		return this.http.get<RecurringEntry[]>(this.api('/recurring'));
	}

	createRecurring(write: RecurringEntryWriteInput): Observable<RecurringEntry> {
		return this.http.post<RecurringEntry>(this.api('/recurring'), write);
	}

	updateRecurring(id: string, write: RecurringEntryWriteInput & { version: number }): Observable<RecurringEntry> {
		return this.http.put<RecurringEntry>(this.api(`/recurring/${encodeURIComponent(id)}`), write);
	}

	/** The draft of a missed day made, or the day let go; the entry as it stands after. */
	answerMissedDay(id: string, answer: RecurringMissedDay): Observable<RecurringEntry> {
		return this.http.post<RecurringEntry>(this.api(`/recurring/${encodeURIComponent(id)}/missed`), answer, QUIET);
	}

	removeRecurring(id: string): Observable<void> {
		return this.http.delete<void>(this.api(`/recurring/${encodeURIComponent(id)}`));
	}

	preview(month: string): Observable<DepreciationRun> {
		return this.http.get<DepreciationRun>(this.api(`/depreciation/${month}`));
	}

	post(month: string): Observable<DepreciationRun> {
		return this.http.post<DepreciationRun>(this.api(`/depreciation/${month}`), {});
	}

	/** The latest month posted taken back, in the books and on each asset; the month then stands ready to post again. */
	undoMonth(month: string, write: DepreciationUndo): Observable<DepreciationRun> {
		return this.http.post<DepreciationRun>(this.api(`/depreciation/${month}/undo`), write, QUIET);
	}
}
