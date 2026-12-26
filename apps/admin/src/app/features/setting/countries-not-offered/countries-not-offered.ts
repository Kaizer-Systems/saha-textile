import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { everyCountry } from '@saha-textile/core-domain/countries';
import { injectMutation, injectQueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Option } from 'ng-select2-component';
import { lastValueFrom, type Observable } from 'rxjs';

import {
	CountriesNotOfferedGateway,
	type CountriesNotOfferedResponse,
	type CountryNotOfferedRow,
	type CountryUse,
} from '@core/countries-not-offered/countries-not-offered.gateway';
import { COUNTRY_LIST_KEY, injectCountryList } from '@core/geo/geo.gateway';
import { apiIssues, apiStatus } from '@core/purchasing/purchasing-format';
import {
	COUNTRIES_NOT_OFFERED_QUERY_KEY,
	injectCountriesNotOfferedQuery,
} from '@data-access/queries/countries-not-offered.queries';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { translateCount } from '@shared/pipes/language.pipes';
import { Button } from '@shared/ui/button/button';
import { countryName } from '@shared/util/country-names';

/** The API's refusal codes, each with the sentence the dialog shows for it. */
const REFUSAL_KEYS: Readonly<Record<string, string>> = {
	country_is_the_shops_own: 'cno_error_country_is_the_shops_own',
	country_already_listed: 'cno_error_country_already_listed',
	unknown_country: 'cno_error_unknown_country',
};

/** Longest note (contracts' COUNTRY_NOTE_MAX, kept here because the admin imports only types from that package). */
const NOTE_MAX = 200;

type Dialog = { kind: 'add' } | { kind: 'edit' | 'remove'; row: CountryNotOfferedRow };

/**
 * Settings › Countries we don't offer (owner, 24 Dec 2026; picture brief section 1). A country here is left out of
 * every country list and every phone-code list of the shop and the admin; whatever already uses it keeps it.
 *
 * Built only from existing pieces (DEC-UI-REUSE): the Languages page's wrapper, Add button, theme table, row actions
 * and theme popup, and the admin's dropdown with search. The API decides every rule again and answers the whole page
 * after each change.
 */
@Component({
	selector: 'app-countries-not-offered',
	templateUrl: './countries-not-offered.html',
	imports: [PageWrapper, TranslocoModule, Button, HasPermissionDirective, Select2],
})
export class CountriesNotOffered {
	private readonly modalService = inject(NgbModal);
	private readonly gateway = inject(CountriesNotOfferedGateway);
	private readonly queryClient = injectQueryClient();
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);

	readonly noteMax = NOTE_MAX;
	readonly pageQuery = injectCountriesNotOfferedQuery();
	readonly rows = computed(() => this.pageQuery.data()?.rows ?? []);
	private readonly lists = injectCountryList();

	readonly dialogTpl = viewChild<TemplateRef<unknown>>('countryDialog');
	readonly dialog = signal<Dialog | null>(null);
	readonly code = signal('');
	readonly note = signal('');
	readonly saving = signal(false);
	readonly error = signal<string | null>(null);
	private ref: NgbModalRef | null = null;

	/** The shop's whole country list; a country already here is shown and can't be picked (except the row's own). */
	readonly options = computed<Select2Option[]>(() => {
		const dialog = this.dialog();
		const own = dialog && dialog.kind !== 'add' ? dialog.row.code : null;
		const listed = new Set(this.rows().map((row) => row.code));
		return everyCountry(this.lists())
			.map(({ code }) => {
				const taken = listed.has(code) && code !== own;
				return { value: code, label: this.name(code), disabled: taken, data: { taken } };
			})
			.sort((a, b) => a.label.localeCompare(b.label));
	});

	/** What fills the ISO and calling code by itself. */
	readonly picked = computed(() => {
		const code = this.code();
		const dialog = this.dialog();
		if (dialog && dialog.kind !== 'add' && dialog.row.code === code) return dialog.row;
		return everyCountry(this.lists()).find((row) => row.code === code) ?? null;
	});

	name(code: string): string {
		return countryName(code, this.transloco.getActiveLang());
	}

	/** "19 countries · none of them is in a saved address, account or order today." */
	usedLine(page: CountriesNotOfferedResponse): string {
		const used = this.used(page.inUse);
		return translateCount(this.transloco, used ? 'cno_used' : 'cno_unused', page.rows.length, { used });
	}

	/** Edit's "In use today: …" for one country. */
	usedToday(use: CountryUse): string {
		return this.used(use) || this.transloco.translate('cno_use_none');
	}

	/** "2 saved addresses, 1 account and 3 orders"; empty when nothing uses it. */
	private used(use: CountryUse): string {
		const lang = this.transloco.getActiveLang();
		const parts = (['addresses', 'accounts', 'orders'] as const)
			.filter((kind) => use[kind] > 0)
			.map((kind) => translateCount(this.transloco, `cno_${kind}`, use[kind]));
		return new Intl.ListFormat(lang === 'en' ? 'en-IN' : lang, { type: 'conjunction' }).format(parts);
	}

	openAdd(): void {
		this.open({ kind: 'add' }, '', '');
	}

	openEdit(row: CountryNotOfferedRow): void {
		this.open({ kind: 'edit', row }, row.code, row.note);
	}

	openRemove(row: CountryNotOfferedRow): void {
		this.open({ kind: 'remove', row }, row.code, row.note);
	}

	/** The popup's main button. */
	confirm(): void {
		const dialog = this.dialog();
		const write = { code: this.code(), note: this.note().trim() };
		if (!dialog || !write.code || this.saving()) return;
		if (dialog.kind === 'add') return this.run(() => this.gateway.add(write));
		if (dialog.kind === 'edit') return this.run(() => this.gateway.change(dialog.row.code, write));
		this.run(() => this.gateway.remove(dialog.row.code));
	}

	cancel(): void {
		this.ref?.dismiss();
	}

	private open(dialog: Dialog, code: string, note: string): void {
		const tpl = this.dialogTpl();
		if (!tpl) return;
		this.dialog.set(dialog);
		this.code.set(code);
		this.note.set(note);
		this.error.set(null);
		const ref = this.modalService.open(tpl, {
			ariaLabelledBy: 'country-dialog-title',
			centered: true,
			windowClass: 'theme-modal text-center',
		});
		this.ref = ref;
		// Closed or dismissed, the popup ends the same way; a dismissal is not an error.
		const closed = (): void => {
			this.ref = null;
			this.dialog.set(null);
		};
		ref.result.then(closed, closed);
	}

	private readonly changeMutation = injectMutation(() => ({
		mutationFn: (change: () => Observable<CountriesNotOfferedResponse>) => lastValueFrom(change()),
		onSuccess: (page: CountriesNotOfferedResponse) => {
			this.queryClient.setQueryData(COUNTRIES_NOT_OFFERED_QUERY_KEY, page);
			// Every country and phone-code list of this admin reads the new list at once.
			void this.queryClient.invalidateQueries({ queryKey: COUNTRY_LIST_KEY });
		},
	}));

	/** Sends a change; a refusal shows in the popup. */
	private run(change: () => Observable<CountriesNotOfferedResponse>): void {
		this.saving.set(true);
		this.error.set(null);
		this.changeMutation.mutate(change, {
			onSuccess: () => {
				this.ref?.close();
				this.notifier.showSuccess(this.transloco.translate('saved'));
			},
			onError: (error) => this.error.set(this.refusal(error)),
			onSettled: () => this.saving.set(false),
		});
	}

	private refusal(error: unknown): string {
		const key = REFUSAL_KEYS[apiIssues(error)[0]?.code ?? ''];
		if (key) return this.transloco.translate(key, { country: this.name(this.code()) });
		// Another person removed the row meanwhile.
		return this.transloco.translate(apiStatus(error) === 404 ? 'cno_error_not_listed' : 'cno_error_not_saved');
	}
}
