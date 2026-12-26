import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter, monthEnd, monthPlus } from '@saha-textile/core-domain/days';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { wordsOfDay } from '@core/i18n/date-language';
import { apiIssueParams, apiProblem } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { monthLabel } from '@features/payroll/payroll-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DateBox, type DateRowNote } from '@shared/ui/date-box/date-box';

import { CatchUpCard } from './catch-up-card';
import { gstProblem, gstProblemWords } from './gst/gst-returns-page';
import { askTakeBackFiling } from './gst/mark-filed-popup';

import type {
	BookPart,
	GstRegistration,
	PeriodHeld,
	PeriodLock,
	PeriodState,
	VoucherAttachment,
} from '@saha-textile/contracts';
import type { DateThing } from '@saha-textile/core-domain/date-rules';

/** T1's columns: "Cash and bank" is one column over the two parts. */
export const PERIOD_COLUMNS: { key: string; parts: BookPart[] }[] = [
	{ key: 'sales', parts: ['sales'] },
	{ key: 'purchases', parts: ['purchases'] },
	{ key: 'stock', parts: ['stock'] },
	{ key: 'cash_bank', parts: ['cash', 'bank'] },
	{ key: 'payroll', parts: ['payroll'] },
	// A-15: money in and out that is no supply by itself (order payments, receipts, refunds, gift cards).
	{ key: 'money', parts: ['money'] },
	{ key: 'journal', parts: ['journal'] },
];

/** The words of each refusal the lock pop-up can meet (core `lockChangeRefusal`, and a lock changed meanwhile). */
export const LOCK_REFUSALS: Readonly<Record<string, string>> = {
	reopen_super_admin_only: 'accounts_reopen_super_admin',
	reopen_gst_filed: 'accounts_reopen_gst_filed',
	year_closed_reopen_year_first: 'accounts_reopen_year_closed',
	year_finalised: 'accounts_reopen_year_finalised',
	period_lock_changed: 'accounts_period_lock_changed',
	location_out_of_scope: 'accounts_period_out_of_scope',
};

/** A column's state in a month: the strictest of its parts (locked > closed for staff > open). */
export function columnState(locks: readonly PeriodLock[], month: string, parts: readonly BookPart[]): PeriodState {
	const rank: Record<PeriodState, number> = { open: 0, closed_for_staff: 1, locked: 2 };
	return parts
		.map((part) => locks.find((l) => l.month === month && l.part === part)?.state ?? 'open')
		.reduce<PeriodState>((worst, s) => (rank[s] > rank[worst] ? s : worst), 'open');
}

/**
 * Accounts › Periods and locks (accounts brief T1, T2, as drawn): each part of the books per month, open, closed
 * for staff or locked; Lock a month closes or locks everything or chosen parts with a reason. Reopening is for
 * the super admin (the API refuses others) and is logged.
 */
@Component({
	selector: 'app-periods',
	imports: [DateBox, PageWrapper, TranslocoModule, FormsModule, CatchUpCard, RouterLink, AdminDatePipe],
	templateUrl: './periods.html',
})
export class PeriodsPage {
	private readonly gateway = inject(LedgerGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly columns = PERIOD_COLUMNS;
	readonly allParts: BookPart[] = ['sales', 'purchases', 'stock', 'cash', 'bank', 'payroll', 'money', 'journal'];
	readonly canLock = computed(() => this.auth.permissions().includes('accounts.lock'));
	readonly grid = injectQuery(() => ({
		queryKey: LEDGER_KEYS.periods,
		queryFn: () => firstValueFrom(this.gateway.periods()),
	}));
	/** This financial year by default; the year before one click away. */
	readonly year = signal<'this' | 'last'>('this');
	/** A month in words, "April 2026", as the payroll screens name months (browser check, 2 Dec). */
	readonly monthWords = (month: string) => (month ? monthLabel(month, this.transloco.getActiveLang()) : '');
	readonly months = computed(() => {
		const months = this.grid.data()?.months ?? [];
		return this.year() === 'this' ? months.slice(12) : months.slice(0, 12);
	});
	readonly yearLabel = computed(() => {
		const first = this.months()[0] ?? '';
		const start = Number(first.slice(0, 4));
		return start ? `${start}-${String((start + 1) % 100).padStart(2, '0')}` : '';
	});
	readonly state = (month: string, parts: readonly BookPart[]) =>
		columnState(this.grid.data()?.locks ?? [], month, parts);
	/** A column's part reopened today: who reopened it and the day it holds through (it locks again the day after). */
	readonly reopened = (month: string, parts: readonly BookPart[]) =>
		(this.grid.data()?.reopened ?? []).find((row) => row.month === month && parts.includes(row.part)) ?? null;

	readonly lockMonth = signal('');
	readonly modalOpen = signal(false);
	/** T2: what still needs doing in the chosen month (a lock may go ahead anyway). */
	readonly checks = injectQuery(() => ({
		queryKey: LEDGER_KEYS.checks(this.lockMonth()),
		queryFn: () => firstValueFrom(this.gateway.periodChecks(this.lockMonth())),
		enabled: this.modalOpen() && !!this.lockMonth() && this.canLock(),
	}));
	readonly everything = signal(true);
	readonly chosen = signal<ReadonlySet<BookPart>>(new Set());
	/** What the person picked; `giving` is what the month is given. */
	readonly lockState = signal<PeriodState>('locked');
	readonly reason = signal('');
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;

	/** The parts the pop-up changes. */
	private readonly picked = computed((): BookPart[] => (this.everything() ? this.allParts : [...this.chosen()]));
	private readonly heldIn = (month: string) => (this.grid.data()?.held ?? []).find((row) => row.month === month);
	/** The months a GST return was filed for say so in the month's list. */
	readonly monthNote = (month: string): DateRowNote | null =>
		this.heldIn(month)?.returns.length ? { text: this.transloco.translate('accounts_month_gst_filed') } : null;
	/**
	 * What holds the month shut for the parts picked, in the words of the one that lasts longest, or null. While
	 * something does, "Staff only" and "Reopen" can't be picked: the API refuses both.
	 */
	readonly held = computed((): string | null => {
		const month = this.heldIn(this.lockMonth());
		if (!month) return null;
		const say = (key: string, params: Record<string, string> = {}) =>
			this.transloco.translate<string>(key, { month: this.monthWords(month.month), year: month.year, ...params });
		if (month.yearStanding === 'finalised') return say('accounts_reopen_year_finalised');
		const parts = this.picked().filter((part) => month.parts.includes(part));
		const returns = this.returnsFiled(month.returns);
		if (month.yearStanding === 'closed')
			return parts.length ? say('accounts_held_filed_closed', { returns }) : say('accounts_reopen_year_closed');
		if (!parts.length) return null;
		const lang = this.transloco.getActiveLang();
		const names = new Intl.ListFormat(lang === 'en' ? 'en-IN' : lang, { type: 'conjunction' }).format(
			parts.map((part) => say(`accounts_part_${part}`).toLowerCase()),
		);
		const others = parts.length < this.picked().length ? ` ${say('accounts_held_others')}` : '';
		return `${say('accounts_held_filed', { returns, parts: names })}${others}`;
	});
	/** "GSTR-1 on 11 Apr, GSTR-3B on 20 Apr 2026": the year is said once where they share it. */
	private returnsFiled(returns: PeriodHeld['returns']): string {
		return returns
			.map(({ returnType, filedOn }, at) => {
				const sameYear = returns[at + 1]?.filedOn.slice(0, 4) === filedOn.slice(0, 4);
				return this.transloco.translate<string>('accounts_held_return', {
					name: returnType,
					day: wordsOfDay(filedOn, {
						day: 'numeric',
						month: 'short',
						...(sameYear ? {} : { year: 'numeric' }),
					}),
				});
			})
			.join(', ');
	}
	/** The state the month is given: never a looser one while something holds it shut. */
	readonly giving = computed((): PeriodState => (this.held() ? 'locked' : this.lockState()));
	/**
	 * Months are closed and locked oldest first: the months before the one picked, from the books' first, with a picked
	 * part still open. They are said and never stop the lock.
	 */
	private readonly earlierOpen = computed((): string[] => {
		const grid = this.grid.data();
		const from = grid?.booksStartMonth ?? grid?.months[0];
		if (!grid || !from || this.giving() === 'open') return [];
		const open: string[] = [];
		for (let month = from; month < this.lockMonth(); month = monthPlus(month, 1)) {
			const held = this.heldIn(month);
			if (held && held.yearStanding !== 'open') continue;
			if (this.picked().some((part) => !held?.parts.includes(part) && this.state(month, [part]) === 'open'))
				open.push(month);
		}
		return open;
	});
	readonly earlier = computed((): string | null => {
		const open = this.earlierOpen();
		if (!open[0]) return null;
		return this.transloco.translate<string>(
			open.length > 1 ? 'accounts_earlier_open_more' : 'accounts_earlier_open',
			{ month: this.monthWords(open[0]), count: open.length },
		);
	});

	private readonly company = inject(CompanyGateway);
	readonly registrations = injectQuery(() => ({
		queryKey: COMPANY_KEYS.registrations,
		queryFn: () => firstValueFrom(this.company.registrations()),
	}));
	readonly activeRegistrations = computed(() => (this.registrations.data() ?? []).filter((r) => r.active !== false));
	/** T1's GSTR-3B column: Filed, Not filed, or "1 of 2" with several GSTINs (G8 marks it). */
	gstr3b(month: string): { filed: number; of: number } {
		const of = this.activeRegistrations().length;
		const filed = (this.grid.data()?.filings ?? []).filter(
			(f) => f.returnType === 'GSTR-3B' && f.month === month,
		).length;
		return { filed, of };
	}

	readonly fileMonth = signal('');
	readonly fileRegistration = signal('');
	readonly arn = signal('');
	readonly filedOn = signal('');
	/** A return is filed from the day after its month on. */
	readonly periodOver = computed((): DateThing[] => [
		{ event: 'period_over', on: this.fileMonth() ? dayAfter(monthEnd(this.fileMonth())) : null },
	]);
	readonly acknowledgement = signal<VoucherAttachment | null>(null);
	readonly filing = signal(false);
	private fileModal: NgbModalRef | null = null;
	/** The GSTINs whose GSTR-3B for a month can be marked filed today, as the server answers it. */
	readonly toFile = (month: string) => {
		const due = (this.grid.data()?.gstr3bToFile ?? []).filter((f) => f.month === month);
		return this.activeRegistrations().filter((r) => due.some((f) => f.gstRegistrationId === r.id));
	};
	readonly unfiledRegistrations = computed(() => this.toFile(this.fileMonth()));
	readonly administrator = this.auth.administrator;
	/** The GSTINs whose filing for a month is their latest, which an Administrator can take back. */
	readonly toTakeBack = (month: string) => {
		const latest = (this.grid.data()?.gstr3bToTakeBack ?? []).filter((f) => f.month === month);
		return (this.registrations.data() ?? []).filter((r) => latest.some((f) => f.gstRegistrationId === r.id));
	};

	async takeBackFiling(registration: Pick<GstRegistration, 'id' | 'gstin'>, month: string): Promise<void> {
		const done = await askTakeBackFiling(
			{ modals: this.modals, transloco: this.transloco, ledger: this.gateway, queries: this.queryClient },
			{
				gstRegistrationId: registration.id,
				gstin: registration.gstin ?? '',
				returnType: 'GSTR-3B',
				month,
				monthName: this.monthWords(month),
			},
		);
		if (done) this.notifier.showSuccess(this.transloco.translate('gst_filing_taken_back'));
	}
	readonly fileGstin = computed(
		() => this.activeRegistrations().find((r) => r.id === this.fileRegistration())?.gstin ?? '',
	);

	openFile(template: TemplateRef<unknown>, month: string): void {
		const [first] = this.toFile(month);
		if (!this.canLock() || !first) return;
		this.fileMonth.set(month);
		this.fileRegistration.set(first.id);
		this.arn.set('');
		this.filedOn.set('');
		this.acknowledgement.set(null);
		this.fileModal = this.modals.open(template, { centered: true });
	}

	async attachAck(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'accounts_ack_file',
			accept: 'any',
			max: 1,
			already: 0,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.[0]) this.acknowledgement.set({ assetId: picked[0].assetId, name: picked[0].name });
	}

	async markFiled(): Promise<void> {
		this.filing.set(true);
		try {
			await firstValueFrom(
				this.gateway.markFiled({
					gstRegistrationId: this.fileRegistration(),
					returnType: 'GSTR-3B',
					month: this.fileMonth(),
					arn: this.arn(),
					filedOn: this.filedOn(),
					acknowledgement: this.acknowledgement(),
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: LEDGER_KEYS.periods });
			this.notifier.showSuccess(this.transloco.translate('accounts_gst_filed_saved'));
			this.fileModal?.close();
		} catch (error) {
			// The refusal's own words (an earlier period not filed yet names its month); the pop-up's own for the rest.
			const code = apiProblem(error, '');
			this.notifier.showError(
				code === 'gst_already_filed'
					? this.transloco.translate('accounts_gst_already_filed')
					: gstProblem(error) === 'gst_problem_failed'
						? this.transloco.translate('accounts_gst_file_failed')
						: gstProblemWords(error, this.transloco),
			);
		} finally {
			this.filing.set(false);
		}
	}

	open(template: TemplateRef<unknown>, month?: string): void {
		// With no month named, its box fills in the last one that is over.
		this.lockMonth.set(month ?? '');
		this.everything.set(true);
		this.chosen.set(new Set());
		this.lockState.set('locked');
		this.reason.set('');
		this.modalOpen.set(true);
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
		void this.modal.result.finally(() => this.modalOpen.set(false)).catch(() => undefined);
	}

	toggle(part: BookPart, on: boolean): void {
		const next = new Set(this.chosen());
		if (on) next.add(part);
		else next.delete(part);
		this.chosen.set(next);
	}

	async lock(): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(
				this.gateway.lock({
					months: [this.lockMonth()],
					parts: this.picked(),
					state: this.giving(),
					reason: this.reason(),
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: LEDGER_KEYS.periods });
			this.notifier.showSuccess(this.transloco.translate('accounts_period_saved'));
			this.modal?.close();
		} catch (error) {
			// The refusal's own words, with the month, the part and the year it names.
			const code = apiProblem(error, '');
			const params = apiIssueParams(error);
			const key = LOCK_REFUSALS[code] ?? 'accounts_period_failed';
			const day = dateRefusal(error, (word, values) => this.transloco.translate(word, values));
			this.notifier.showError(
				day ??
					this.transloco.translate(key, {
						...params,
						month: typeof params['month'] === 'string' ? this.monthWords(params['month']) : '',
						part: this.transloco.translate(`accounts_part_${params['part'] ?? ''}`),
					}),
			);
			// Someone else changed a lock: the grid reads again, so the next change is made on what stands.
			if (code === 'period_lock_changed')
				await this.queryClient.invalidateQueries({ queryKey: LEDGER_KEYS.periods });
		} finally {
			this.busy.set(false);
		}
	}
}
