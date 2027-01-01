import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';

import { runtimeConfig } from '@core/config/runtime-config';
import { QUIET_ERRORS } from '@core/interceptors/request-flags';
import { PAGE_EXPLAINS_ERRORS } from '@core/shipping/shipping.gateway';

import type {
	PageSalesRow,
	LayoutExport,
	PageSalesResponse,
	GoLiveBudgetLine,
	LayoutProblemView,
	BringBackRequest,
	CancelSwitchRequest,
	GoLiveRequest,
	GoLiveResponse,
	GoLiveView,
	LayoutHistoryResponse,
	PageBuilderAlerts,
	RevisionRow,
	RowNote,
	AdminBuilderPage,
	AdminBuilderPageRow,
	AdminLayoutRow,
	AdminLayoutView,
	AdminSavedBlockRow,
	ComingUpResponse,
	LayoutLockResponse,
	PreviewCodeResponse,
	CreateLayoutRequest,
	PageSection,
	PageSettings,
	PageSettingsUpdate,
	RenameLayoutRequest,
	SaveBlockRequest,
	UpdateBlockRequest,
	SaveLayoutDraft,
	WordsMap,
	WordsMapBand,
} from '@saha-textile/contracts';
import type { Observable } from 'rxjs';

/** A save its page names, with its refusal said there. */
const saidByPage = (context = new HttpContext()) => ({ context: context.set(QUIET_ERRORS, true) });

export type {
	WordsMap,
	WordsMapBand,
	PageSalesRow,
	LayoutExport,
	PageSalesResponse,
	GoLiveBudgetLine,
	LayoutProblemView,
	BringBackRequest,
	CancelSwitchRequest,
	GoLiveRequest,
	GoLiveResponse,
	GoLiveView,
	LayoutHistoryResponse,
	PageBuilderAlerts,
	RevisionRow,
	RowNote,
	AdminBuilderPage,
	AdminBuilderPageRow,
	AdminLayoutRow,
	AdminLayoutView,
	AdminSavedBlockRow,
	ComingUpResponse,
	LayoutLockResponse,
	PreviewCodeResponse,
	CreateLayoutRequest,
	PageSection,
	PageSettings,
	PageSettingsUpdate,
	RenameLayoutRequest,
	SaveBlockRequest,
	UpdateBlockRequest,
	SaveLayoutDraft,
};

/**
 * Store Front › Page Builder on the API (Page Builder brief PG-1, PG-2, B): the pages, one page's layouts, a layout
 * open in the builder. Read with `theme_option.index`, saved with `theme_option.edit`. A draft saved over a newer
 * revision answers 409 `layout_moved_on` with who saved it and when. A page or pop-up that asks for something says why
 * it was refused itself, so the general notice stays out of it.
 */
@Injectable({ providedIn: 'root' })
export class PageBuilderGateway {
	private readonly http = inject(HttpClient);

	private url(path: string): string {
		return `${runtimeConfig.apiUrl}/admin/page-builder${path}`;
	}

	pages(): Observable<AdminBuilderPageRow[]> {
		return this.http.get<AdminBuilderPageRow[]>(this.url('/pages'));
	}

	page(type: string): Observable<AdminBuilderPage> {
		return this.http.get<AdminBuilderPage>(this.url(`/pages/${encodeURIComponent(type)}`), PAGE_EXPLAINS_ERRORS);
	}

	/** P3: refused (400, issues `page_settings_incomplete` [field, locale]) until every shop language is filled. */
	saveSettings(type: string, body: PageSettingsUpdate): Observable<AdminBuilderPage> {
		return this.http.put<AdminBuilderPage>(
			this.url(`/pages/${encodeURIComponent(type)}/settings`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** SG-17: every switch still ahead, on every page. */
	comingUp(): Observable<ComingUpResponse> {
		return this.http.get<ComingUpResponse>(this.url('/coming-up'));
	}

	/** `context` names the save on a page that stays open over more than one of them (`onceFor`). */
	createLayout(type: string, body: CreateLayoutRequest, context?: HttpContext): Observable<AdminLayoutView> {
		return this.http.post<AdminLayoutView>(
			this.url(`/pages/${encodeURIComponent(type)}/layouts`),
			body,
			saidByPage(context),
		);
	}

	layout(id: string): Observable<AdminLayoutView> {
		return this.http.get<AdminLayoutView>(this.url(`/layouts/${encodeURIComponent(id)}`), PAGE_EXPLAINS_ERRORS);
	}

	saveDraft(id: string, body: SaveLayoutDraft): Observable<AdminLayoutView> {
		return this.http.put<AdminLayoutView>(
			this.url(`/layouts/${encodeURIComponent(id)}/draft`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** E4: take or keep the editing lock; the builder calls it every 30 s while open. */
	lock(id: string): Observable<LayoutLockResponse> {
		return this.http.post<LayoutLockResponse>(this.url(`/layouts/${encodeURIComponent(id)}/lock`), {});
	}

	/** P5: how words read over each spot of a picture's computer and phone versions, for every colour choice. */
	wordsMap(picture: {
		desktop: string;
		desktopVersion: string | null;
		phone: string | null;
		phoneVersion: string | null;
	}): Observable<WordsMap> {
		const params: Record<string, string> = { desktop: picture.desktop };
		if (picture.desktopVersion) params['desktopVersion'] = picture.desktopVersion;
		if (picture.phone) params['phone'] = picture.phone;
		if (picture.phone && picture.phoneVersion) params['phoneVersion'] = picture.phoneVersion;
		return this.http.get<WordsMap>(this.url('/words-map'), { params });
	}

	/** Step 6: a one-time code for the shop's /__preview address (a minute, used once); a saved revision for Look. */
	previewCode(id: string, revisionId: string | null = null): Observable<PreviewCodeResponse> {
		return this.http.post<PreviewCodeResponse>(this.url(`/layouts/${encodeURIComponent(id)}/preview-code`), {
			revisionId,
		});
	}

	/** E1, P6: what Go Live would change, its checks and speed budget, and whether this admin may go live. */
	goLiveView(id: string): Observable<GoLiveView> {
		return this.http.get<GoLiveView>(this.url(`/layouts/${encodeURIComponent(id)}/go-live`), PAGE_EXPLAINS_ERRORS);
	}

	/** E2, E5: refused with 400 `go_live_refused` (and the problems) or 409 `layout_moved_on`. */
	goLive(id: string, body: GoLiveRequest): Observable<GoLiveResponse> {
		return this.http.post<GoLiveResponse>(
			this.url(`/layouts/${encodeURIComponent(id)}/go-live`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** Why it failed is said by the toast; the popup itself only offers to read it again. */
	history(id: string): Observable<LayoutHistoryResponse> {
		return this.http.get<LayoutHistoryResponse>(this.url(`/layouts/${encodeURIComponent(id)}/history`));
	}

	bringBack(id: string, body: BringBackRequest): Observable<AdminLayoutView> {
		return this.http.post<AdminLayoutView>(
			this.url(`/layouts/${encodeURIComponent(id)}/bring-back`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** SG-18: ask the owner and super admins to review this draft. */
	askReview(id: string, note: string): Observable<void> {
		return this.http.post<void>(
			this.url(`/layouts/${encodeURIComponent(id)}/review-request`),
			{ note },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	closeReview(id: string): Observable<void> {
		return this.http.delete<void>(this.url(`/layouts/${encodeURIComponent(id)}/review-request`));
	}

	cancelSwitch(type: string, body: CancelSwitchRequest): Observable<AdminBuilderPage> {
		return this.http.post<AdminBuilderPage>(
			this.url(`/pages/${encodeURIComponent(type)}/cancel-switch`),
			body,
			PAGE_EXPLAINS_ERRORS,
		);
	}

	cancelWaiting(type: string, layoutId: string): Observable<AdminBuilderPage> {
		return this.http.delete<AdminBuilderPage>(
			this.url(`/pages/${encodeURIComponent(type)}/waiting/${encodeURIComponent(layoutId)}`),
		);
	}

	/** SG-15: bring back the layout that showed before the one showing now, named as the page offered it. */
	putBack(type: string, revisionId: string): Observable<AdminBuilderPage> {
		return this.http.post<AdminBuilderPage>(
			this.url(`/pages/${encodeURIComponent(type)}/put-back`),
			{ revisionId },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** SG-15: super admins only; others are refused (403). */
	safeMode(type: string, on: boolean): Observable<AdminBuilderPage> {
		return this.http.put<AdminBuilderPage>(
			this.url(`/pages/${encodeURIComponent(type)}/safe-mode`),
			{ on },
			PAGE_EXPLAINS_ERRORS,
		);
	}

	/** SG-22: a layout as a file for another environment. */
	exportLayout(id: string): Observable<LayoutExport> {
		return this.http.get<LayoutExport>(this.url(`/layouts/${encodeURIComponent(id)}/export`), PAGE_EXPLAINS_ERRORS);
	}

	/** SG-22: a layout file from another environment becomes a new layout of this page. */
	importLayout(type: string, file: LayoutExport, context: HttpContext): Observable<AdminLayoutView> {
		return this.http.post<AdminLayoutView>(
			this.url(`/pages/${encodeURIComponent(type)}/import`),
			file,
			saidByPage(context),
		);
	}

	/** SG-23: paid orders while each layout showed. */
	sales(type: string): Observable<PageSalesResponse> {
		return this.http.get<PageSalesResponse>(this.url(`/pages/${encodeURIComponent(type)}/sales`));
	}

	/** The bell's Page Builder lines (SG-12, SG-18). */
	alerts(): Observable<PageBuilderAlerts> {
		return this.http.get<PageBuilderAlerts>(this.url('/alerts'));
	}

	unlock(id: string): Observable<void> {
		return this.http.delete<void>(this.url(`/layouts/${encodeURIComponent(id)}/lock`));
	}

	blocks(): Observable<AdminSavedBlockRow[]> {
		return this.http.get<AdminSavedBlockRow[]>(this.url('/blocks'));
	}

	createBlock(body: SaveBlockRequest, context: HttpContext): Observable<AdminSavedBlockRow> {
		return this.http.post<AdminSavedBlockRow>(this.url('/blocks'), body, saidByPage(context));
	}

	updateBlock(id: string, body: UpdateBlockRequest): Observable<AdminSavedBlockRow> {
		return this.http.put<AdminSavedBlockRow>(this.url(`/blocks/${encodeURIComponent(id)}`), body);
	}

	removeBlock(id: string): Observable<void> {
		return this.http.delete<void>(this.url(`/blocks/${encodeURIComponent(id)}`));
	}

	rename(id: string, body: RenameLayoutRequest): Observable<AdminLayoutView> {
		return this.http.patch<AdminLayoutView>(this.url(`/layouts/${encodeURIComponent(id)}`), body);
	}
}
