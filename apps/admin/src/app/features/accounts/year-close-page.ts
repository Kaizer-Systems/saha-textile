import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter } from '@saha-textile/core-domain/days';
import { addDays, financialYearOfDay, istDay } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, Select2OptionDirective, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { refusalCode, refusalWords } from '@core/accounts/books-refusal';
import { yearStartMonth } from '@core/accounts/company-year';
import { YEAR_CLOSE_KEYS, YearCloseGateway } from '@core/accounts/year-close.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { monthLabel } from '@features/payroll/payroll-format';
import { askConfirm } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { WholeNumbersPipe } from '@shared/pipes/whole-numbers.pipe';
import { DateBox } from '@shared/ui/date-box/date-box';

import type {
	ProfitChoice,
	ProfitChoiceOption,
	ProfitShareRow,
	YearCloseCheck,
	YearCloseConfirm,
	YearCloseEvent,
	YearCloseView,
	YearFinalBasis,
} from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** The label of a year that runs across two calendar years from `start`: `2025-26`. */
export function yearLabel(start: number): string {
	return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** The books year before the one a day falls in, for a year starting in the company's month. */
const yearBefore = (year: { from: string }, startMonth: number) =>
	financialYearOfDay(addDays(year.from, -1), startMonth);

/**
 * The last books year that has ended on a day (India): in November 2026, 2025-26 for a year that starts in April.
 * The year starts in the company's own month (Settings › Company, as `/me` sent it); no month is written here.
 */
export function lastEndedYear(now = new Date(), startMonth = yearStartMonth()): string {
	return yearBefore(financialYearOfDay(istDay(now), startMonth), startMonth).label;
}

/**
 * The years offered: the one running now and the three before it, leaving out any that ended before the books began
 * (browser check, 2 Dec: a business whose books start in April 2026 was asked to close 2025-26).
 */
export function yearChoices(
	now = new Date(),
	booksStartOn: string | null = null,
	startMonth = yearStartMonth(),
): string[] {
	const years = [financialYearOfDay(istDay(now), startMonth)];
	while (years.length < 4) years.push(yearBefore(years.at(-1) as (typeof years)[number], startMonth));
	return years.filter((year, at) => !at || !booksStartOn || year.to >= booksStartOn).map((year) => year.label);
}

/** The year the page opens on: the last one ended, or the running one when the books began after it ended. */
export function openingYear(choices: readonly string[], now = new Date(), startMonth = yearStartMonth()): string {
	const ended = lastEndedYear(now, startMonth);
	return choices.includes(ended) ? ended : (choices[0] as string);
}

/** A check's icon, as drawn: done, needs doing, a warning, or not in use. */
export function checkIcon(state: YearCloseCheck['state']): string {
	return {
		ok: 'ri-checkbox-circle-line text-success',
		attention: 'ri-close-circle-line text-danger',
		warning: 'ri-error-warning-line text-warning',
		not_in_use: 'ri-checkbox-blank-circle-line text-muted',
	}[state];
}

/** C-10: what makes a closed year final, in the order the page offers them (the server's own list). */
export const FINAL_BASES: readonly YearFinalBasis[] = ['accounts_approved', 'audited', 'income_tax_return_filed'];

/** C-10: the words of a history line: a reopening by the Administrator alone has its own. */
export function eventKey(event: Pick<YearCloseEvent, 'kind' | 'alone'>): string {
	return `year_close_event_${event.kind}${event.kind === 'reopened' && event.alone ? '_alone' : ''}`;
}

const sameChoice = (one: ProfitChoice, other: ProfitChoice) => JSON.stringify(one) === JSON.stringify(other);

/** The shortest reason the server keeps for a mark on the year (an accepted count, a not-counted note, pay outside). */
export const MARK_REASON_MIN = 10;

/**
 * The balance a bank's statement shows, as the server takes it: money in the account positive, an overdrawn or owed
 * balance negative. Null when nothing (or no number) is typed.
 */
export function statementBalance(typed: string, side: 'in' | 'owed'): number | null {
	const amount = typed.trim() === '' ? Number.NaN : Number(typed);
	if (!Number.isFinite(amount) || amount < 0) return null;
	return side === 'owed' && amount > 0 ? -amount : amount;
}

/**
 * Close the year (accounts brief T3): the ten checks with what is still open, the closing entries, then the year locked
 * for everyone. The accountant prepares; the owner or the CA closes. After the close (C-10): the latest closed year is
 * reopened on the Administrator's request with a second person's approval, and a year is marked finalised.
 *
 * Four checks are settled on the page itself when their own screen can't settle them: a bank account with no statement
 * lines has its year-end balance confirmed, a full count far from the year's end is accepted with a reason, a warehouse
 * that was not counted carries the Administrator's note, and months the staff were paid outside the app are marked.
 */
@Component({
	selector: 'app-year-close-page',
	imports: [
		DateBox,
		WholeNumbersPipe,
		NumberDirective,
		PageWrapper,
		Select2,
		Select2OptionDirective,
		TranslocoModule,
		FormsModule,
		RouterLink,
		HasPermissionDirective,
		AdminDatePipe,
	],
	templateUrl: './year-close-page.html',
})
export class YearClosePage {
	private readonly gateway = inject(YearCloseGateway);
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly auth = inject(AuthStore);
	private readonly modals = inject(NgbModal);

	/** Rupees with the sign kept: a loss, a negative share or a capital below nil read with their minus. */
	readonly money = (paise: number) => (paise < 0 ? `−${rupees(-paise)}` : rupees(paise));
	readonly icon = checkIcon;
	private readonly company = inject(CompanyGateway);
	readonly profile = injectQuery(() => ({
		queryKey: COMPANY_KEYS.profile,
		queryFn: () => firstValueFrom(this.company.profile()),
	}));
	readonly years = computed(() => yearChoices(new Date(), this.profile.data()?.booksStartOn ?? null));
	private readonly asked = toSignal(this.route.queryParamMap.pipe(map((q) => q.get('year'))), { initialValue: null });
	readonly year = computed(() => this.asked() ?? openingYear(this.years()));
	readonly view = injectQuery(() => ({
		queryKey: YEAR_CLOSE_KEYS.one(this.year()),
		queryFn: () => firstValueFrom(this.gateway.view(this.year())),
	}));
	readonly note = signal('');
	readonly busy = signal(false);
	readonly checks = computed(() => this.view.data()?.checks ?? []);
	/** YC1: the choice being picked, until it is saved (null: the one in force). */
	readonly picked = signal<ProfitChoice | null>(null);
	/** The year as it read when the picking began: the choice is saved over that one (null: over the one shown). */
	private pickedOver: YearCloseView | null = null;
	readonly chosen = computed(() => this.picked() ?? this.view.data()?.profitChoice ?? null);
	readonly dirty = computed(() => {
		const picked = this.picked();
		const saved = this.view.data()?.profitChoice;
		return !!picked && !!saved && !sameChoice(picked, saved);
	});
	/** YC3's rows, one per part of the sharing, with a figure for each partner. */
	readonly shareParts = ['interestPaise', 'remunerationPaise', 'sharePaise', 'totalPaise', 'tdsPaise'] as const;

	total(rows: readonly ProfitShareRow[], part: (typeof this.shareParts)[number]): number {
		return rows.reduce((sum, row) => sum + row[part], 0);
	}

	pickChoice(option: ProfitChoiceOption): void {
		const now = this.chosen();
		this.startPicking({
			option,
			reserveBasis: now?.reserveBasis ?? 'percent',
			reserveValue: now?.reserveValue ?? 0,
		});
	}

	private startPicking(choice: ProfitChoice): void {
		this.pickedOver ??= this.view.data() ?? null;
		this.picked.set(choice);
	}

	private dropPick(): void {
		this.picked.set(null);
		this.pickedOver = null;
	}

	setReserve(change: Partial<Pick<ProfitChoice, 'reserveBasis' | 'reserveValue'>>): void {
		const now = this.chosen();
		if (now)
			this.startPicking({
				...now,
				...change,
				reserveValue: Math.max(0, Number(change.reserveValue ?? now.reserveValue) || 0),
			});
	}

	async saveChoice(): Promise<void> {
		const profitChoice = this.chosen();
		if (!profitChoice) return;
		// A refused save keeps what was picked and typed, so it can be put right and saved again.
		if (await this.confirm({ profitChoice }, this.pickedOver ?? undefined)) this.dropPick();
	}

	/** Saves a part of the year over the year as the page shows it, or as it read when the person began. */
	private confirm(
		write: Partial<Omit<YearCloseConfirm, 'revision'>>,
		over: YearCloseView | undefined = this.view.data(),
	): Promise<boolean> {
		const revision = over?.revision ?? 0;
		return this.act(
			() => firstValueFrom(this.gateway.confirm(this.year(), { ...write, revision })),
			'year_close_saved',
		);
	}

	/** Another year: a choice picked for this one and not saved stays with it. */
	pick(year: string): void {
		this.dropPick();
		void this.router.navigate([], { queryParams: { year } });
	}

	/** C-10: who is looking: the Administrator asks and finalises; someone else who may lock months answers. */
	readonly administrator = computed(() => this.auth.administrator());
	readonly canLock = computed(() => this.auth.permissions().includes('accounts.lock'));
	private readonly me = computed(() => this.auth.user()?.id ?? '');
	/** The people who may approve a request this person makes: everyone who may lock months, but not themselves. */
	readonly others = computed(() => (this.view.data()?.lockHolders ?? []).filter((h) => h.userId !== this.me()));
	readonly otherNames = computed(() =>
		this.others()
			.map((h) => h.name)
			.join(', '),
	);
	/** The standing request is this person's own, so someone else answers it. */
	readonly mine = computed(() => this.view.data()?.reopenRequest?.askedBy === this.me());
	/** Who may answer the standing request: everyone who may lock months, but not the asker. */
	readonly answerers = computed(() => {
		const asker = this.view.data()?.reopenRequest?.askedBy;
		return (this.view.data()?.lockHolders ?? [])
			.filter((h) => h.userId !== asker)
			.map((h) => h.name)
			.join(', ');
	});
	readonly reopenReason = signal('');
	readonly refuseReason = signal('');
	readonly eventKey = eventKey;
	readonly finalBasis = signal<YearFinalBasis | null>(null);
	readonly finalOn = signal('');
	readonly finalReference = signal('');
	readonly finalBox = viewChild(DateBox);
	/** A year is signed off from the day after its last one on. */
	readonly yearOver = computed((): DateThing[] => {
		const last = this.view.data()?.to;
		return [{ event: 'period_over', on: last ? dayAfter(last) : null }];
	});
	readonly basisOptions = computed<Select2Data>(() =>
		FINAL_BASES.map((basis) => ({
			value: basis,
			label: this.transloco.translate(`year_close_final_basis_${basis}`),
		})),
	);

	pickBasis(event: Select2UpdateEvent): void {
		const picked = FINAL_BASES.find((basis) => basis === event.value);
		this.finalBasis.set(picked ?? null);
	}

	/** C-10: ask to reopen, or reopen alone when nobody else may lock months; asked once more before it goes. */
	async askReopen(): Promise<boolean> {
		const alone = !this.others().length;
		const yes = await askConfirm(this.modals, {
			icon: 'ri-lock-unlock-line',
			title: 'year_close_reopen_confirm_title',
			body: alone ? 'year_close_reopen_confirm_alone' : 'year_close_reopen_confirm_ask',
			params: { year: this.year() },
			yes: alone ? 'year_close_reopen_now' : 'year_close_reopen_ask',
		});
		if (!yes) return false;
		const done = await this.act(
			() => firstValueFrom(this.gateway.askReopen(this.year(), { reason: this.reopenReason().trim() })),
			alone ? 'year_close_reopened' : 'year_close_reopen_asked',
		);
		if (done) this.reopenReason.set('');
		return done;
	}

	/** C-10: the second person's answer to the request the page shows. */
	async answerReopen(approve: boolean): Promise<boolean> {
		const request = this.view.data()?.reopenRequest;
		if (!request) return false;
		if (
			approve &&
			!(await askConfirm(this.modals, {
				icon: 'ri-lock-unlock-line',
				title: 'year_close_reopen_confirm_title',
				body: 'year_close_reopen_approve_confirm',
				params: { year: this.year() },
				yes: 'year_close_reopen_approve',
			}))
		)
			return false;
		const done = await this.act(
			() =>
				firstValueFrom(
					this.gateway.answerReopen(this.year(), {
						requestId: request.id,
						approve,
						reason: approve ? '' : this.refuseReason().trim(),
					}),
				),
			approve ? 'year_close_reopened' : 'year_close_reopen_refused',
		);
		if (done) this.refuseReason.set('');
		return done;
	}

	/** C-10: mark the year finalised; asked once more, since it can never be taken back. */
	async finalise(): Promise<boolean> {
		const basis = this.finalBasis();
		if (!basis || !this.finalOn()) return false;
		const yes = await askConfirm(this.modals, {
			icon: 'ri-lock-2-line',
			title: 'year_close_final_confirm_title',
			body: 'year_close_final_confirm',
			params: { year: this.year() },
			yes: 'year_close_final_mark',
			danger: true,
		});
		if (!yes) return false;
		return this.act(
			() =>
				firstValueFrom(
					this.gateway.finalise(this.year(), {
						basis,
						on: this.finalOn(),
						reference: this.finalReference().trim() || null,
					}),
				),
			'year_close_final_done',
		);
	}

	/** What is typed beside a step until it is saved, by the step's own key (a bank account, a count, a warehouse). */
	readonly typed = signal<Record<string, string>>({});
	readonly reasonMin = MARK_REASON_MIN;

	textOf(key: string): string {
		return this.typed()[key] ?? '';
	}

	type(key: string, text: string | number | null): void {
		this.typed.update((all) => ({ ...all, [key]: text === null ? '' : String(text) }));
	}

	/** A reason long enough for the server to keep. */
	reasonReady(key: string): boolean {
		return this.textOf(key).trim().length >= MARK_REASON_MIN;
	}

	/** The bank accounts the year's close still asks about, or whose balance was confirmed by hand. */
	readonly banksToSettle = computed(() =>
		(this.view.data()?.banks ?? []).filter((bank) => bank.state === 'open' || bank.state === 'confirmed'),
	);
	/** Which way each typed statement balance is: in the account (the default), or overdrawn or owed. */
	readonly bankSides = signal<Record<string, 'in' | 'owed'>>({});

	sideOf(bankAccountId: string): 'in' | 'owed' {
		return this.bankSides()[bankAccountId] ?? 'in';
	}

	setSide(bankAccountId: string, side: string): void {
		this.bankSides.update((all) => ({ ...all, [bankAccountId]: side === 'owed' ? 'owed' : 'in' }));
	}

	bankBalance(bankAccountId: string): number | null {
		return statementBalance(this.textOf(`bank:${bankAccountId}`), this.sideOf(bankAccountId));
	}

	/** Confirms the balance the statement shows on the year's last day, for an account with no lines to reconcile. */
	async confirmBank(bankAccountId: string): Promise<boolean> {
		const statementBalanceINR = this.bankBalance(bankAccountId);
		if (statementBalanceINR === null) return false;
		const done = await this.act(
			() => firstValueFrom(this.gateway.confirmBank(this.year(), bankAccountId, { statementBalanceINR })),
			'year_close_saved',
		);
		if (done) this.type(`bank:${bankAccountId}`, '');
		return done;
	}

	takeBackBank(bankAccountId: string): Promise<boolean> {
		return this.act(
			() => firstValueFrom(this.gateway.confirmBank(this.year(), bankAccountId, { statementBalanceINR: null })),
			'year_close_saved',
		);
	}

	/** Full counts further from the year's end than the distance: each counts for the year once accepted with a reason. */
	readonly farCounts = computed(() => this.view.data()?.stock?.farCounts ?? []);
	/** Warehouses no count settles yet, and those that carry the Administrator's not-counted note. */
	readonly uncounted = computed(() => (this.view.data()?.stock?.locations ?? []).filter((l) => l.how === null));
	readonly notCounted = computed(() =>
		(this.view.data()?.stock?.locations ?? []).filter((l) => l.how === 'not_counted'),
	);

	/** The warehouse a count was made at; a count of every warehouse says so. */
	placeName(locationId: string | null): string {
		const place = (this.view.data()?.stock?.locations ?? []).find((l) => l.locationId === locationId);
		return place?.name ?? this.transloco.translate('year_close_every_warehouse');
	}

	/** Days from the year's end, without the sign: the words say before or after. */
	readonly daysAway = (days: number) => Math.abs(days);

	async acceptCount(countId: string): Promise<boolean> {
		const key = `count:${countId}`;
		if (!this.reasonReady(key)) return false;
		const done = await this.act(
			() => firstValueFrom(this.gateway.acceptCount(this.year(), countId, { reason: this.textOf(key).trim() })),
			'year_close_saved',
		);
		if (done) this.type(key, '');
		return done;
	}

	withdrawCount(countId: string): Promise<boolean> {
		return this.act(
			() => firstValueFrom(this.gateway.acceptCount(this.year(), countId, { reason: null })),
			'year_close_saved',
		);
	}

	/** The Administrator's note that a warehouse was not physically counted. */
	async noteNotCounted(locationId: string): Promise<boolean> {
		const key = `place:${locationId}`;
		if (!this.reasonReady(key)) return false;
		const done = await this.act(
			() =>
				firstValueFrom(
					this.gateway.stockNotCounted(this.year(), { locationId, reason: this.textOf(key).trim() }),
				),
			'year_close_saved',
		);
		if (done) this.type(key, '');
		return done;
	}

	/**
	 * Takes a warehouse's not-counted note back. A note written for every warehouse at once still stands after the
	 * warehouse's own is gone: it is taken back only after the person is asked, since it goes for all of them.
	 */
	async takeBackNotCounted(locationId: string): Promise<boolean> {
		const own = await this.run(() =>
			firstValueFrom(this.gateway.stockNotCounted(this.year(), { locationId, reason: null })),
		);
		if (!own) return false;
		const stands = own.view.stock?.locations.some((l) => l.locationId === locationId && l.how === 'not_counted');
		if (!stands) {
			this.notifier.showSuccess(this.transloco.translate('year_close_saved'));
			return true;
		}
		const yes = await askConfirm(this.modals, {
			icon: 'ri-error-warning-line',
			title: 'year_close_not_counted_all_title',
			body: 'year_close_not_counted_all_body',
			params: { year: this.year() },
			yes: 'year_close_take_back',
		});
		if (!yes) return false;
		return this.act(
			() => firstValueFrom(this.gateway.stockNotCounted(this.year(), { locationId: null, reason: null })),
			'year_close_saved',
		);
	}

	/** Months someone was on the rolls with no payroll posted, and those marked as paid outside the app. */
	readonly payrollOpen = computed(() => (this.view.data()?.payroll ?? []).filter((p) => p.state === 'open'));
	readonly payrollOutside = computed(() => (this.view.data()?.payroll ?? []).filter((p) => p.state === 'outside'));
	readonly monthOptions = computed<Select2Data>(() =>
		this.payrollOpen().map((p) => ({
			value: p.month,
			label: monthLabel(p.month, this.transloco.getActiveLang()),
		})),
	);
	readonly outsideMonths = signal<string[]>([]);
	readonly monthWords = (month: string) => monthLabel(month, this.transloco.getActiveLang());

	pickMonths(event: Select2UpdateEvent): void {
		this.outsideMonths.set((Array.isArray(event.value) ? event.value : []).map(String));
	}

	/** Marks the picked months as paid outside the app, with the reason. */
	async markOutside(): Promise<boolean> {
		const months = this.outsideMonths();
		if (!months.length || !this.reasonReady('payroll')) return false;
		const done = await this.act(
			() =>
				firstValueFrom(
					this.gateway.payrollOutside(this.year(), { months, reason: this.textOf('payroll').trim() }),
				),
			'year_close_saved',
		);
		if (done) {
			this.outsideMonths.set([]);
			this.type('payroll', '');
		}
		return done;
	}

	takeBackOutside(month: string): Promise<boolean> {
		return this.act(
			() => firstValueFrom(this.gateway.payrollOutside(this.year(), { months: [month], reason: null })),
			'year_close_saved',
		);
	}

	/**
	 * Runs a step and reads the page again. Answers with the year as the server sent it back, or null when the step was
	 * refused (the refusal is shown).
	 */
	private async run(call: () => Promise<YearCloseView>): Promise<{ view: YearCloseView } | null> {
		this.busy.set(true);
		try {
			const view = await call();
			// This step moved the year on: a choice still being picked goes over it now, unless the one in force changed too.
			if (this.pickedOver && sameChoice(this.pickedOver.profitChoice, view.profitChoice)) this.pickedOver = view;
			await this.queries.invalidateQueries({ queryKey: YEAR_CLOSE_KEYS.one(this.year()) });
			return { view };
		} catch (error) {
			// A refusal names what it is about (the year to close or reopen first) in its params.
			const { key, params } = refusalWords(error, 'year_close_problem_', (word, values) =>
				this.transloco.translate(word, values),
			);
			this.notifier.showError(this.transloco.translate(key, params));
			// Someone else moved the year on: the page reads it again, so the next press is made on what stands.
			if (refusalCode(error) === 'year_close_changed') this.pickedOver = null;
			await this.queries.invalidateQueries({ queryKey: YEAR_CLOSE_KEYS.one(this.year()) });
			return null;
		} finally {
			this.busy.set(false);
		}
	}

	/** Runs a step; true when it went through, false when it was refused (the refusal is shown). */
	private async act(call: () => Promise<YearCloseView>, done: string): Promise<boolean> {
		const went = await this.run(call);
		if (went) this.notifier.showSuccess(this.transloco.translate(done));
		return !!went;
	}

	confirmAccruals(): Promise<boolean> {
		return this.confirm({ accruals: true });
	}

	carrySuspense(): Promise<boolean> {
		return this.confirm({ suspenseNote: this.note() });
	}

	postClosing(): Promise<boolean> {
		return this.act(() => firstValueFrom(this.gateway.postClosing(this.year())), 'year_close_posted');
	}

	close(): Promise<boolean> {
		return this.act(() => firstValueFrom(this.gateway.close(this.year())), 'year_close_closed');
	}
}
