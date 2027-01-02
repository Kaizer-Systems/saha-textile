import { Component, computed, effect, inject, signal, untracked, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import {
	booksStartDays,
	BUSINESS_KIND_LIST,
	companyProblems,
	kindEffects,
	kindStays,
	newDeedDays,
	partnerRemunerationLimitINR,
} from '@saha-textile/core-domain/company';
import { dayBefore } from '@saha-textile/core-domain/days';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { ACCOUNTS_TEMPLATE_KEYS, AccountsTemplatesGateway } from '@core/accounts/accounts-templates.gateway';
import { refusalCode } from '@core/admin-users/refusals';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import {
	apiIssueParams,
	apiProblem,
	shortDate,
	ShortDatePipe,
	ShortDateTimePipe,
} from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DetailChanges } from '@shared/components/detail-change/detail-changes';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { injectLocationReach } from '@shared/util/location-reach';
import { MadeFrom } from '@shared/util/made-from';
import { saidRefusal } from '@shared/util/said-refusals';

import { CompanyTurnover } from './company-turnover';

import type {
	BusinessKind,
	CompanyProfile,
	Director,
	Partner,
	PartnerDeed,
	Shareholder,
} from '@saha-textile/contracts';

/** The refusals with words of their own on this page; any other failure keeps its general line. */
const COMPANY_REFUSALS: readonly string[] = [
	'books_start_needed',
	'books_start_after_first_entry',
	'books_start_earlier_super_admin',
	'books_start_opening_received',
	'company_profile_changed',
	'company_profile_needed',
	'company_edit_needed',
	'detail_has_begun',
	'detail_row_unknown',
	'kind_locked_books_exist',
	// What the page finds itself before it sends (`companyProblems`), should the API find it all the same.
	'proprietor_needed',
	'partners_two_or_more',
	'partner_shares_total_100',
	'llp_two_designated_partners',
	'opc_one_shareholder',
	'opc_nominee_needed',
	'company_two_directors',
	'company_one_director',
	'cin_needed',
	'llpin_needed',
	'paid_up_over_authorised',
	'deed_dates_out_of_order',
	'location_out_of_scope',
];

/** The book profit of the note's example ("on ₹10 lakh of book profit"), as its words write it. */
const EXAMPLE_BOOK_PROFIT_INR = 1_000_000;

const newId = (prefix: string): string => `${prefix}_${Math.random().toString(36).slice(2, 10)}`;

/** What is typed on the page: a step of its own (the names over time, the confirmed day, a turnover) changes the rest. */
const typedOn = (profile: CompanyProfile): Partial<CompanyProfile> => ({
	...profile,
	...{ updatedAt: undefined, updatedBy: undefined, names: undefined, yearTurnovers: undefined },
	...{ booksStartConfirmedAt: undefined, booksStartConfirmedBy: undefined, assetFirstMonth: undefined },
});

/**
 * Settings › Company (accounts brief J1 and CT1–CT5; owner-approved 2026-11-23). Pick the kind of
 * business (public limited is not offered), then its numbers and its owners: the proprietor and any
 * other businesses under the same PAN, partners with capital, profit share, interest and pay, LLP
 * designated partners, or a company's directors, shareholders and capital (one-person company with
 * its nominee). The side says what the kind sets; problems show from the same rules the API uses.
 * The kind unlocks its accounts templates (AT1): "What opens" lists them, Save sets up the books from them, and once the
 * company has its books the kind stays: another kind is a new company, in a new system (developer, 31 Dec 2026).
 */
@Component({
	selector: 'app-company-profile',
	imports: [
		...[PageWrapper, TranslocoModule, FormsModule, TitleCaseDirective, DateBox, ShortDatePipe, ShortDateTimePipe],
		CompanyTurnover,
	],
	templateUrl: './company-profile.html',
})
export class CompanyProfileSettings {
	private readonly gateway = inject(CompanyGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly templates = inject(AccountsTemplatesGateway);
	private readonly changes = inject(DetailChanges);
	private readonly reach = injectLocationReach();

	readonly kinds = BUSINESS_KIND_LIST;
	readonly canEdit = computed(() => this.auth.permissions().includes('company.edit'));
	readonly query = injectQuery(() => ({
		queryKey: COMPANY_KEYS.profile,
		queryFn: () => firstValueFrom(this.gateway.profile()),
	}));
	/** The earlier names, and one that holds from a day to come ("When a detail changes", approved 31 Dec 2026). */
	readonly names = injectQuery(() => ({
		queryKey: COMPANY_KEYS.names,
		queryFn: () => firstValueFrom(this.gateway.names()),
	}));
	readonly form = signal<CompanyProfile | null>(null);
	/** The copy the form was filled from: a save over a newer one is refused. */
	private readonly madeFrom = new MadeFrom<Partial<CompanyProfile>>();
	/** AT1: what the kind picked opens, and whether the books are set up already. */
	readonly opens = injectQuery(() => ({
		queryKey: ACCOUNTS_TEMPLATE_KEYS.opens(this.form()?.kind ?? 'proprietorship'),
		queryFn: () => firstValueFrom(this.templates.opens(this.form()?.kind ?? 'proprietorship')),
	}));
	readonly booksSetUp = computed(() => this.opens.data()?.booksSetUp ?? false);
	/**
	 * Whether this person may set up the books; null while that hangs on where they work and the answer is on its way, and
	 * no once it couldn't be read. The books belong to the whole company, so the API lets only an Administrator, or a
	 * person who works at every open location.
	 */
	private readonly maySetUpBooks = computed<boolean | null>(() => {
		if (!this.auth.permissions().includes('accounts_template.edit')) return false;
		if (this.auth.administrator()) return true;
		if (this.reach.ready()) return this.reach.everyOpen().every((id) => !this.reach.lookOnly(id));
		return this.reach.failed() ? false : null;
	});
	/** The first reading is in: the page shows, with the button it keeps. */
	private readonly opened = signal(false);
	/**
	 * AT1: whether Save sets up the books as well; otherwise it saves the company by itself. Said once, as the page opens,
	 * from what is known then, so the button doesn't change under the hand: after that only its own press changes it.
	 */
	readonly setsUpBooks = signal(false);
	readonly saving = signal(false);
	readonly effects = computed(() => (this.form() ? kindEffects(this.form()!.kind) : null));
	/** The day the books start as the books themselves stand, and whether a person confirmed the one set. */
	readonly booksStart = injectQuery(() => ({
		queryKey: COMPANY_KEYS.booksStart,
		queryFn: () => firstValueFrom(this.gateway.booksStart()),
	}));
	/** What the books hold besides, as the save reads it: their earliest entry, and balances brought in. */
	private readonly facts = computed(() => {
		const { earliestEntryOn = null, openingBalancesOn = null } = this.booksStart.data() ?? {};
		return { earliestEntryOn, openingBalancesOn };
	});
	/** What limits the day the books start, by the rule the save goes by (core `booksStartDays`). */
	readonly startDays = computed(() => {
		const current = this.booksStart.data()?.booksStartOn ?? null;
		return booksStartDays({ current, superAdmin: this.auth.administrator(), ...this.facts() });
	});
	/** Whether the kind can't be picked any more, by the rule the save goes by (core `kindStays`). */
	readonly kindStays = computed(() =>
		kindStays({ saved: !!this.query.data()?.updatedAt, booksSetUp: this.booksSetUp(), ...this.facts() }),
	);
	/** Each director's first day as saved. */
	readonly savedSince = computed(() => new Map(this.query.data()?.directors.map(({ id, since }) => [id, since])));
	private readonly dateBoxes = viewChildren(DateBox);
	/** A day that can't be used says so under its box, and nothing is saved until it is right. */
	readonly dayRefused = computed(() => this.dateBoxes().some((box) => box.invalid()));
	/**
	 * What stops the save: the kind's own rules, a company being set up with no day for its books to start, and a director
	 * whose first day is still to be picked.
	 */
	readonly problems = computed<string[]>(() => {
		const form = this.form();
		if (!form) return [];
		const noStart = !form.booksStartOn && !this.booksStart.data()?.proposed;
		const noSince = this.isCompany(form.kind) && form.directors.some(({ since }) => !since);
		return [
			...companyProblems(form),
			...(noStart ? ['books_start_needed'] : []),
			...(noSince ? ['director_since_needed'] : []),
		];
	});
	/** The day set, while nobody has confirmed it and the form still shows it. */
	readonly startToConfirm = computed(() => {
		const state = this.booksStart.data();
		const shown = this.form()?.booksStartOn;
		return state?.booksStartOn && !state.confirmedAt && shown === state.booksStartOn ? state : null;
	});
	/** Whether the form holds anything not saved yet: confirming the day reads the page again. */
	readonly edited = computed(() => JSON.stringify(this.form()) !== JSON.stringify(this.query.data() ?? null));
	readonly shareTotal = computed(() =>
		(this.form()?.partners ?? []).reduce((sum, partner) => sum + partner.profitSharePercent, 0),
	);
	readonly totalShares = computed(() =>
		(this.form()?.shareholders ?? []).reduce((sum, holder) => sum + holder.shares, 0),
	);
	/** What the law allows the partners this year, with the most remuneration on an example book profit. */
	readonly partnerPay = computed(() => {
		const rules = this.opens.data()?.partnerPay;
		return rules
			? {
					percent: rules.interestCapPercent,
					limit: partnerRemunerationLimitINR(EXAMPLE_BOOK_PROFIT_INR, rules).toLocaleString('en-IN'),
				}
			: null;
	});

	constructor() {
		// The page opens once the company, what its kind opens and where the person works have been read, each waited for
		// until it has answered or failed for good, its further tries included. With one of the last two failed it opens
		// all the same, and Save saves the company by itself.
		effect(() => {
			const maySetUp = this.maySetUpBooks();
			if (this.opened() || !this.query.data() || this.opens.isPending() || maySetUp === null) return;
			this.setsUpBooks.set(maySetUp && this.opens.data()?.booksSetUp === false);
			this.opened.set(true);
		});
		effect(() => {
			const data = this.query.data();
			if (!data || !this.opened()) return;
			const shown = untracked(this.form) ?? data;
			const filled = this.madeFrom.fillsWith(
				{ id: 'company', updatedAt: data.updatedAt },
				typedOn(data),
				typedOn(shown),
			);
			if (filled) this.form.set(structuredClone(data));
		});
	}

	set<K extends keyof CompanyProfile>(key: K, value: CompanyProfile[K]): void {
		this.form.update((form) => (form ? { ...form, [key]: value } : form));
	}

	/** A stored day in the reader's words. */
	day(date: string): string {
		return shortDate(date);
	}

	/**
	 * The refusal's own words, with the day that stops it, or that no answer came; the page's general line for anything else.
	 */
	private refused(error: unknown): string {
		const lost = lostCodeOf(error);
		if (lost) return this.transloco.translate(lost);
		const wrongDay = dateRefusal(error, (key, params) => this.transloco.translate(key, params ?? {}));
		if (wrongDay) return wrongDay;
		const code = [refusalCode(error), apiProblem(error, '')].find((said) => COMPANY_REFUSALS.includes(said));
		if (!code) return saidRefusal(error, this.transloco) ?? this.transloco.translate('company_save_failed');
		const { first, from, count } = apiIssueParams(error);
		const day = (on: unknown) => (on ? shortDate(String(on)) : '');
		return this.transloco.translate(`co_problem_${code}`, { first: day(first), from: day(from), count });
	}

	/** Confirms the day the books start as it stands; another day is confirmed by saving it. */
	async confirmStart(): Promise<void> {
		const state = this.startToConfirm();
		if (!state?.booksStartOn || !this.canEdit() || this.edited()) return;
		this.saving.set(true);
		try {
			await firstValueFrom(
				this.gateway.confirmBooksStart(state.booksStartOn, this.query.data()?.updatedAt ?? null),
			);
			// The day's own query sits under the profile's key, so both are read again.
			await this.queryClient.invalidateQueries({ queryKey: COMPANY_KEYS.profile });
			this.notifier.showSuccess(this.transloco.translate('co_books_start_confirmed'));
		} catch (error) {
			this.notifier.showError(this.refused(error));
		} finally {
			this.saving.set(false);
		}
	}

	/** Takes back the names that hold from a day to come; what is typed in the form stays. */
	async undoNames(id: string): Promise<void> {
		if (!this.canEdit() || this.saving()) return;
		this.saving.set(true);
		try {
			await firstValueFrom(this.gateway.undoNames(id, this.query.data()?.updatedAt ?? null));
			await this.queryClient.invalidateQueries({ queryKey: COMPANY_KEYS.profile });
			this.notifier.showSuccess(this.transloco.translate('company_saved'));
		} catch (error) {
			this.notifier.showError(this.refused(error));
		} finally {
			this.saving.set(false);
		}
	}

	pickKind(kind: BusinessKind): void {
		if (this.canEdit() && !this.kindStays()) this.set('kind', kind);
	}

	setProprietor(change: Partial<NonNullable<CompanyProfile['proprietor']>>): void {
		const current = this.form()?.proprietor ?? { name: '', pan: '', openingCapitalINR: 0 };
		this.set('proprietor', { ...current, ...change } as CompanyProfile['proprietor']);
	}

	addPartner(): void {
		const partner: Partner = {
			id: newId('ptn'),
			name: '',
			pan: '',
			working: true,
			capitalINR: 0,
			profitSharePercent: 0,
			interestOnCapitalPercent: 0,
			monthlyRemunerationINR: 0,
			remunerationBasis: 'monthly',
			remunerationPercent: 0,
			designated: false,
			dpin: null,
		};
		this.set('partners', [...(this.form()?.partners ?? []), partner]);
	}

	/** YC2 "A new deed from a date": the day the next deed starts, while it is being picked. */
	readonly newDeedOn = signal('');
	/** The first day it can start: the day after the deed in force began. */
	readonly newDeedAfter = computed(() => newDeedDays(this.form()?.deedFrom).follows);

	/** Today's terms are kept as an earlier deed ending the day before, and the partners' terms rule from the new day. */
	startNewDeed(): void {
		const form = this.form();
		const day = this.newDeedOn();
		if (!form || !day || (form.deedFrom !== null && day <= form.deedFrom)) return;
		const kept: PartnerDeed = {
			from: form.deedFrom,
			to: dayBefore(day),
			interestBasis: form.interestBasis,
			lossYearCharges: form.lossYearCharges,
			partners: form.partners.map((p) => ({
				id: p.id,
				name: p.name,
				working: p.working,
				profitSharePercent: p.profitSharePercent,
				interestOnCapitalPercent: p.interestOnCapitalPercent,
				monthlyRemunerationINR: p.monthlyRemunerationINR,
				remunerationBasis: p.remunerationBasis,
				remunerationPercent: p.remunerationPercent,
			})),
		};
		this.form.set({ ...form, earlierDeeds: [...form.earlierDeeds, kept], deedFrom: day });
		this.newDeedOn.set('');
	}

	/** An earlier deed's shares in one line: "Arindam 60% · Rupa 40%". */
	deedShares(deed: PartnerDeed): string {
		return deed.partners.map((p) => `${p.name} ${p.profitSharePercent}%`).join(' · ');
	}
	patchPartner(id: string, change: Partial<Partner>): void {
		this.set(
			'partners',
			(this.form()?.partners ?? []).map((partner) => (partner.id === id ? { ...partner, ...change } : partner)),
		);
	}
	removePartner(id: string): void {
		this.set(
			'partners',
			(this.form()?.partners ?? []).filter((partner) => partner.id !== id),
		);
	}

	/** A new director's box fills itself with today, by India's day and never this computer's clock. */
	addDirector(): void {
		const director: Director = {
			id: newId('dir'),
			name: '',
			din: '',
			since: '',
			paidAs: 'none',
		};
		this.set('directors', [...(this.form()?.directors ?? []), director]);
	}
	patchDirector(id: string, change: Partial<Director>): void {
		this.set(
			'directors',
			(this.form()?.directors ?? []).map((director) =>
				director.id === id ? { ...director, ...change } : director,
			),
		);
	}
	removeDirector(id: string): void {
		this.set(
			'directors',
			(this.form()?.directors ?? []).filter((director) => director.id !== id),
		);
	}

	addShareholder(): void {
		const holder: Shareholder = { id: newId('shr'), name: '', shares: 1 };
		this.set('shareholders', [...(this.form()?.shareholders ?? []), holder]);
	}
	patchShareholder(id: string, change: Partial<Shareholder>): void {
		this.set(
			'shareholders',
			(this.form()?.shareholders ?? []).map((holder) => (holder.id === id ? { ...holder, ...change } : holder)),
		);
	}
	removeShareholder(id: string): void {
		this.set(
			'shareholders',
			(this.form()?.shareholders ?? []).filter((holder) => holder.id !== id),
		);
	}

	addOtherBusiness(): void {
		this.set('otherBusinesses', [
			...(this.form()?.otherBusinesses ?? []),
			{ tradeName: '', gstin: null, runsAs: 'own_deployment' },
		]);
	}
	patchOtherBusiness(index: number, change: Partial<CompanyProfile['otherBusinesses'][number]>): void {
		this.set(
			'otherBusinesses',
			(this.form()?.otherBusinesses ?? []).map((b, i) => (i === index ? { ...b, ...change } : b)),
		);
	}
	removeOtherBusiness(index: number): void {
		this.set(
			'otherBusinesses',
			(this.form()?.otherBusinesses ?? []).filter((_, i) => i !== index),
		);
	}

	/** A text field that stores null when emptied. */
	text(value: string): string | null {
		const trimmed = value.trim();
		return trimmed ? trimmed.toUpperCase() : null;
	}

	num(value: unknown): number {
		const n = Number(value);
		return Number.isFinite(n) && n >= 0 ? n : 0;
	}

	isCompany(kind: BusinessKind): boolean {
		return kind === 'private_limited' || kind === 'private_limited_opc';
	}

	isFirm(kind: BusinessKind): boolean {
		return kind === 'partnership' || kind === 'llp';
	}

	async save(): Promise<void> {
		const form = this.form();
		if (!form || !this.canEdit() || this.problems().length || this.dayRefused()) return;
		this.saving.set(true);
		try {
			const { updatedAt, updatedBy, ...rest } = form;
			void updatedBy;
			// A kind without directors doesn't show them, so one still without a day can't be put right there.
			const write = { ...rest, directors: rest.directors.filter(({ since }) => since) };
			const before = this.query.data();
			const copy = this.madeFrom.expectedUpdatedAt ?? updatedAt ?? null;
			// AT1: the first save sets up the books from the templates the kind unlocks, in the same step.
			const withBooks = this.setsUpBooks();
			const done = await this.changes.save(
				{
					subject: { kind: 'company', id: 'company' },
					was: { name: before?.legalName, tradeName: before?.tradeName, pan: before?.pan },
					is: { name: write.legalName, tradeName: write.tradeName, pan: write.pan },
				},
				(change) =>
					firstValueFrom(
						withBooks
							? this.gateway.saveWithBooks(write, copy, change)
							: this.gateway.saveProfile(write, copy, change),
					),
			);
			// The window was left: the form stands as it was typed.
			if (!done) return;
			this.madeFrom.saved({ id: 'company', updatedAt: done.saved.updatedAt }, typedOn(form));
			await this.queryClient.invalidateQueries({ queryKey: COMPANY_KEYS.profile });
			if (withBooks) {
				this.setsUpBooks.set(false);
				await this.queryClient.invalidateQueries({ queryKey: ['accounts-templates'] });
			}
			this.notifier.showSuccess(this.transloco.translate('company_saved'));
		} catch (error) {
			this.notifier.showError(this.refused(error));
			// From now on the button saves the company by itself, as the refusal says.
			if (refusalCode(error) === 'location_out_of_scope') this.setsUpBooks.set(false);
		} finally {
			this.saving.set(false);
		}
	}
}
