import { Component, computed, inject, signal, viewChildren } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { BANK_KEYS, BanksGateway } from '@core/accounts/banks.gateway';
import { booksRefusalKey, lostWords, refusalCode, type RefusalWords } from '@core/accounts/books-refusal';
import { dateSaid } from '@core/date-rules/date-refusal';
import { LocationsGateway, worksAtRows } from '@core/locations/locations.gateway';
import { apiIssueParams } from '@core/purchasing/purchasing-format';
import { OpenedRecord } from '@core/state/opened-record';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { AdvancedDropdown } from '@shared/ui/advanced-dropdown/advanced-dropdown';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

import type { BankAccountKind, BankAccountWrite } from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

const BANK_CODES = new Set([
	'bank_account_exists',
	'bank_account_changed',
	'bank_account_not_found',
	'bank_opening_needs_date',
	'bank_opening_is_posted',
	'books_need_a_location',
	'bank_layout_incomplete',
	'bank_layout_unknown',
	'match_rule_needs_words',
	'match_rule_then_wrong',
	'match_rule_unknown',
	'bank_line_already_matched',
	'bank_line_nothing_to_accept',
	'bank_line_nothing_to_reject',
	'bank_line_not_matched',
	'bank_line_not_found',
	'bank_line_accepted',
	'bank_link_entry_taken',
	'bank_entry_changed',
	'bank_link_entry_not_on_account',
	'bank_link_amount_differs',
	'bank_link_one_way',
	'bank_topup_money_out_only',
	'statement_totals_differ',
	'match_rule_needs_gateway',
	'bank_transfer_same_account',
	'bank_transfer_already_booked',
	'bank_account_off',
	'location_unknown',
	// Refunds brief D1: draft entries on Reconcile.
	'bank_line_draft_needs_confirm',
	'bank_line_no_draft',
	'bank_draft_bank_amount_differs',
	'bank_draft_already_posted',
	'gst_rate_not_in_force',
	'location_out_of_scope',
]);

/** The refusals whose words are kept under another name. */
const BANK_WORDS: Readonly<Record<string, string>> = { bank_account_in_use: 'bank_problem_in_use' };

/** A refusal in the bank screens' words; anything else is the general failure. */
export function bankProblemKey(code: string): string {
	return BANK_WORDS[code] ?? (BANK_CODES.has(code) ? `bank_problem_${code}` : 'bank_problem_failed');
}

/** A refusal on a bank screen: its own words, else the books' (a locked month, cash not there), else the general ones. */
export function bankRefusal(code: string, values: Readonly<Record<string, string | number>> = {}): RefusalWords {
	const key = bankProblemKey(String(code.split(':')[0]));
	return (key === 'bank_problem_failed' ? booksRefusalKey(code, values) : null) ?? { key, params: {} };
}

/** A failed bank call in words: that no answer came; a day that may not be used says which days work; else as `bankRefusal`. */
export const bankProblem = (error: unknown, transloco: Pick<TranslocoService, 'translate'>): RefusalWords =>
	lostWords(error) ??
	dateSaid(error, (key, params) => transloco.translate(key, params)) ??
	bankRefusal(refusalCode(error), apiIssueParams(error));

/** Brief 26 B8: `bank_account_in_use:<reason>,…`, the reasons an account can't be switched off, each a word key. */
export function bankInUseKeys(code: string): string[] {
	return code.startsWith('bank_account_in_use:')
		? code
				.slice('bank_account_in_use:'.length)
				.split(',')
				.map((reason) => `bank_in_use_${reason}`)
		: [];
}

export const BANK_KINDS: readonly BankAccountKind[] = [
	'current',
	'savings',
	'cash_credit',
	'overdraft',
	'fixed_deposit',
	'credit_card',
];

const blank = (): BankAccountWrite => ({
	kind: 'current',
	ifsc: '',
	bankName: '',
	branch: '',
	holder: '',
	number: '',
	shortName: '',
	limitINR: null,
	ratePercent: null,
	maturesOn: null,
	locationId: null,
	locationIds: [],
	openingINR: 0,
	openingOn: null,
	chequeFrom: '',
	chequeTo: '',
	upiIds: [],
	active: true,
});

/**
 * Add or change a bank account (accounts brief BA2): the IFSC fills the bank from the app's own list; the kind decides
 * the group (a cash credit or overdraft with its limit, a fixed deposit with its rate and maturity); the opening
 * balance posts on its day when the account is added and is never changed here after.
 */
@Component({
	selector: 'app-bank-form',
	imports: [
		DateBox,
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		AdvancedDropdown,
		TitleCaseDirective,
		ReadFailed,
		RecordMissing,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './bank-form.html',
})
export class BankFormPage {
	private readonly gateway = inject(BanksGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly queries = inject(QueryClient);

	readonly kinds = BANK_KINDS;
	readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id'))), { initialValue: null });
	readonly locations = injectQuery(() => ({
		queryKey: ['locations', 'list'],
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	/** Brief 26 B6: the locations it can be used at, for the "Used at" search. */
	readonly placeOptions = computed(() =>
		worksAtRows(this.locations.data() ?? []).map((l) => ({ id: l.id, name: l.name })),
	);
	readonly form = signal<BankAccountWrite>(blank());
	/** B8: why the account couldn't be switched off, as word keys. */
	readonly inUse = signal<string[]>([]);
	readonly version = signal(0);
	readonly upiText = signal('');
	readonly busy = signal(false);
	readonly problem = signal<RefusalWords | null>(null);
	readonly credit = computed(() => ['cash_credit', 'overdraft', 'credit_card'].includes(this.form().kind));
	readonly deposit = computed(() => this.form().kind === 'fixed_deposit');
	private readonly dayBoxes = viewChildren(DateBox);
	/** The day it matures as saved: it stays, whatever the limits say now. */
	readonly maturesSaved = signal<string | null>(null);
	/** The account in the address: an empty form saved over it would take its number and everything else it has. */
	readonly account = new OpenedRecord();
	/** A loan is due, and a deposit matures, on or after the day it was opened. */
	readonly opened = computed((): DateThing[] => [{ event: 'account_opened', on: this.form().openingOn }]);
	readonly ready = computed(() => {
		const f = this.form();
		return (
			/^[A-Z]{4}0[A-Z0-9]{6}$/.test(f.ifsc) &&
			f.bankName.trim().length >= 2 &&
			f.holder.trim().length >= 2 &&
			/^[0-9A-Z]{6,20}$/.test(f.number) &&
			f.shortName.trim().length >= 2 &&
			(!f.openingINR || !!f.openingOn) &&
			!this.dayBoxes().some((box) => box.invalid()) &&
			!this.account.waiting() &&
			!this.busy()
		);
	});

	constructor() {
		void this.load();
	}

	async load(): Promise<void> {
		const id = this.route.snapshot?.paramMap?.get('id');
		if (!id) return;
		const a = await firstValueFrom(this.account.read(this.gateway.one(id)), { defaultValue: null });
		if (!a) return;
		this.form.set({
			kind: a.kind,
			ifsc: a.ifsc,
			bankName: a.bankName,
			branch: a.branch,
			holder: a.holder,
			number: a.number,
			shortName: a.shortName,
			limitINR: a.limitINR,
			ratePercent: a.ratePercent,
			maturesOn: a.maturesOn,
			locationId: a.locationId,
			locationIds: a.locationIds,
			openingINR: a.openingINR,
			openingOn: a.openingOn,
			chequeFrom: a.chequeFrom,
			chequeTo: a.chequeTo,
			upiIds: a.upiIds,
			active: a.active,
		});
		this.maturesSaved.set(a.maturesOn);
		this.version.set(a.version);
		this.upiText.set(a.upiIds.join(', '));
	}

	set<K extends keyof BankAccountWrite>(key: K, value: BankAccountWrite[K]): void {
		this.form.update((f) => ({ ...f, [key]: value }));
	}

	/** B6 "Used at": the locations picked; its own vouchers book at the first. */
	pickPlaces(ids: unknown[]): void {
		const locationIds = ids.map(String);
		this.form.update((f) => ({ ...f, locationIds, locationId: locationIds[0] ?? f.locationId }));
	}

	/** The IFSC fills the bank, from the app's own list, when it knows it. */
	async ifsc(code: string): Promise<void> {
		const upper = code.trim().toUpperCase();
		this.set('ifsc', upper);
		if (upper.length !== 11) return;
		const found = await firstValueFrom(this.gateway.ifsc(upper)).catch(() => null);
		if (found?.bankName && !this.form().bankName) this.set('bankName', found.bankName);
	}

	async save(): Promise<void> {
		if (!this.ready()) return;
		const write = {
			...this.form(),
			upiIds: this.upiText()
				.split(',')
				.map((u) => u.trim())
				.filter((u) => u.length >= 3),
		};
		this.busy.set(true);
		this.problem.set(null);
		this.inUse.set([]);
		try {
			const id = this.id();
			const saved = await firstValueFrom(
				id ? this.gateway.edit(id, { ...write, version: this.version() }) : this.gateway.add(write),
			);
			await this.queries.invalidateQueries({ queryKey: BANK_KEYS.all });
			await this.router.navigate(['/accounts/banks', saved.id]);
		} catch (error) {
			this.inUse.set(bankInUseKeys(refusalCode(error)));
			this.problem.set(bankProblem(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	cancel(): void {
		const id = this.id();
		void this.router.navigate(id ? ['/accounts/banks', id] : ['/accounts/banks']);
	}
}
