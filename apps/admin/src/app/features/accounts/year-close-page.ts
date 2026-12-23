import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { addDays, financialYearOfDay, istDay } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom, map } from 'rxjs';

import { yearStartMonth } from '@core/accounts/company-year';
import { YEAR_CLOSE_KEYS, YearCloseGateway } from '@core/accounts/year-close.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { apiIssueParams, apiProblem } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { askConfirm } from '@features/purchasing/shared/popups';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type {
	ProfitChoice,
	ProfitChoiceOption,
	ProfitShareRow,
	YearCloseCheck,
	YearCloseEvent,
	YearCloseView,
	YearFinalBasis,
} from '@saha-textile/contracts';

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

/**
 * Close the year (accounts brief T3): the ten checks with what is still open, the closing entries, then the year locked
 * for everyone. The accountant prepares; the owner or the CA closes. After the close (C-10): the latest closed year is
 * reopened on the Administrator's request with a second person's approval, and a year is marked finalised.
 */
@Component({
	selector: 'app-year-close-page',
	imports: [
		NumberDirective,
		PageWrapper,
		Select2,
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
	readonly chosen = computed(() => this.picked() ?? this.view.data()?.profitChoice ?? null);
	readonly dirty = computed(() => {
		const picked = this.picked();
		const saved = this.view.data()?.profitChoice;
		return !!picked && !!saved && JSON.stringify(picked) !== JSON.stringify(saved);
	});
	/** YC3's rows, one per part of the sharing, with a figure for each partner. */
	readonly shareParts = ['interestPaise', 'remunerationPaise', 'sharePaise', 'totalPaise', 'tdsPaise'] as const;

	total(rows: readonly ProfitShareRow[], part: (typeof this.shareParts)[number]): number {
		return rows.reduce((sum, row) => sum + row[part], 0);
	}

	pickChoice(option: ProfitChoiceOption): void {
		const now = this.chosen();
		this.picked.set({ option, reserveBasis: now?.reserveBasis ?? 'percent', reserveValue: now?.reserveValue ?? 0 });
	}

	setReserve(change: Partial<Pick<ProfitChoice, 'reserveBasis' | 'reserveValue'>>): void {
		const now = this.chosen();
		if (now)
			this.picked.set({
				...now,
				...change,
				reserveValue: Math.max(0, Number(change.reserveValue ?? now.reserveValue) || 0),
			});
	}

	async saveChoice(): Promise<void> {
		const profitChoice = this.chosen();
		if (!profitChoice) return;
		// A refused save keeps what was picked and typed, so it can be put right and saved again.
		if (
			await this.act(
				() => firstValueFrom(this.gateway.confirm(this.year(), { profitChoice })),
				'year_close_saved',
			)
		)
			this.picked.set(null);
	}

	pick(year: string): void {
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
	/** Today in India: a finalising paper is never dated after it. */
	readonly today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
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

	/** Runs a step; true when it went through, false when it was refused (the refusal is shown). */
	private async act(call: () => Promise<YearCloseView>, done: string): Promise<boolean> {
		this.busy.set(true);
		try {
			await call();
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: YEAR_CLOSE_KEYS.one(this.year()) });
			return true;
		} catch (error) {
			// A refusal names what it is about (the year to close or reopen first) in its params.
			this.notifier.showError(
				this.transloco.translate(`year_close_problem_${apiProblem(error, 'failed')}`, apiIssueParams(error)),
			);
			// Someone else moved the year on: the page reads it again, so the next press is made on what stands.
			await this.queries.invalidateQueries({ queryKey: YEAR_CLOSE_KEYS.one(this.year()) });
			return false;
		} finally {
			this.busy.set(false);
		}
	}

	confirmAccruals(): Promise<boolean> {
		return this.act(
			() => firstValueFrom(this.gateway.confirm(this.year(), { accruals: true })),
			'year_close_saved',
		);
	}

	carrySuspense(): Promise<boolean> {
		return this.act(
			() => firstValueFrom(this.gateway.confirm(this.year(), { suspenseNote: this.note() })),
			'year_close_saved',
		);
	}

	postClosing(): Promise<boolean> {
		return this.act(() => firstValueFrom(this.gateway.postClosing(this.year())), 'year_close_posted');
	}

	close(): Promise<boolean> {
		return this.act(() => firstValueFrom(this.gateway.close(this.year())), 'year_close_closed');
	}
}
