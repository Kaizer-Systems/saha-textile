import { Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { dayAfter } from '@saha-textile/core-domain/days';
import { financialYearOfDay } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { yearStartMonth } from '@core/accounts/company-year';
import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { unreadOf } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import { rangeWords } from './attendance-words';
import { ExtraDayArrearsPopup } from './extra-day-arrears-popup';
import { injectPayFrom } from './pay-from';
import { monthShortLabel, payrollRefusal } from './payroll-format';
import { RevisePayPopup } from './revise-pay-popup';

import type { ArrearsOn, EmployeeView, IncrementPlan, IncrementRowsInputValue } from '@saha-textile/contracts';

type PlanKind = IncrementPlan['kind'];

/** The first day of the company's books year after today's: where a cycle usually starts. */
export function nextCycleStart(today: string): string {
	return dayAfter(financialYearOfDay(today, yearStartMonth()).to);
}

/** The brief's example bands (TCS's FY26 cycle as reported, rounded): a starting point, edited freely. */
export const STARTING_BANDS = [
	{ rating: 'A+', pct: 12 },
	{ rating: 'A', pct: 8 },
	{ rating: 'B', pct: 3 },
	{ rating: 'C', pct: 0 },
];

/**
 * Payroll › Increments (brief 26 SR3, approved 2026-11-26): an increment cycle for many people at once. Who (store,
 * department, joined before), the plan (by rating band, the same %, or the same amount; saved by name and reused),
 * each row's rating and % typed over, every row worked out as a single revision is, the year's cost, the Export menu,
 * and Accept for the rows selected; a row with a blocking check is never selected. Opened from a minimum-wage notice it
 * holds only the people below it, each raised to the new least pay from the notice's day.
 */
@Component({
	selector: 'app-increments-page',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		ExportMenu,
		DateBox,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './increments-page.html',
})
export class IncrementsPage {
	private readonly gateway = inject(PayrollGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly modals = inject(NgbModal);

	readonly from = injectPayFrom(nextCycleStart);
	private readonly fromBox = viewChild<DateBox>('fromBox');
	/** A day the cycle may start on; each person's own days are judged on their row. */
	private readonly fromOk = computed(() => !!this.from() && !this.fromBox()?.invalid());
	/** The cycle's day in the admin's words for the heading: "1 Oct 2026", never "2026-10-01". */
	readonly fromWords = computed(() => rangeWords(this.from(), ''));
	readonly reason = signal('');
	readonly store = signal('');
	readonly department = signal('');
	readonly joinedBefore = signal('');
	readonly planName = signal('');
	readonly kind = signal<PlanKind>('rating');
	readonly bands = signal(STARTING_BANDS.map((b) => ({ ...b })));
	readonly pct = signal(5);
	readonly amountMonth = signal(1_000);
	/** Each person's rating, % typed over, and whether they are left out. */
	readonly ratings = signal<Record<string, string>>({});
	readonly typedPct = signal<Record<string, number>>({});
	readonly unselected = signal<Record<string, boolean>>({});
	readonly busy = signal(false);
	/** The plan as it was picked or saved here: its save names that copy, so a newer one is never written over. */
	private plan: IncrementPlan | null = null;

	private readonly noticeId = inject(ActivatedRoute).snapshot.queryParamMap.get('notice');
	/** The minimum-wage notice the page was opened from, with who is still below it. */
	readonly notice = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.all, 'wage-notice', this.noticeId],
		queryFn: () => firstValueFrom(this.gateway.wageNotice(this.noticeId as string)),
		enabled: !!this.noticeId,
	}));
	private readonly raises = computed(
		() => new Map((this.notice.data()?.people ?? []).flatMap((p) => (p.raise ? [[p.employeeId, p.raise]] : []))),
	);
	/** Each raise as the notice works it out, until another plan is picked. */
	private readonly toLeast = signal(!!this.noticeId);
	/** Filled in once: what somebody changes after that stays. */
	private filled = false;
	private readonly fill = effect(() => {
		const notice = this.notice.data();
		if (!notice || this.filled) return;
		this.filled = true;
		untracked(() => {
			this.from.set(notice.from);
			this.reason.set(this.transloco.translate('inc_notice_why', { date: this.day(notice.dated) }));
			this.kind.set('percent');
			this.pct.set([...this.raises().values()][0]?.pct ?? 0);
		});
	});
	readonly day = (iso: string) => rangeWords(iso, '');
	/** What the notice says on top of the page: who it raises, and what the months already paid still owe. */
	readonly noticeWords = computed(() => {
		const notice = this.notice.data();
		if (!notice) return null;
		const lang = this.transloco.getActiveLang();
		const rupees = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2 });
		const { months, paidIn, people } = notice;
		return {
			key: ['inc_from_notice_unpaid', 'inc_from_notice'][months.length] ?? 'inc_from_notice_many',
			words: {
				date: this.day(notice.dated),
				n: this.raises().size,
				months: new Intl.ListFormat(lang).format(months.map((month) => monthShortLabel(month, lang))),
				amount: rupees(notice.owedINR),
				month: paidIn ? monthShortLabel(paidIn, lang) : '',
			},
			byHand: people
				.flatMap(({ name, byHand }) => (byHand ? [`${name} (₹${rupees(byHand.inr)})`] : []))
				.join(', '),
		};
	});
	/** The day a person's own raise starts, when the notice's day can't be theirs. */
	ownStart(id: string): string | null {
		const own = this.raises().get(id)?.from;
		return own && own > this.from() ? own : null;
	}

	readonly employees = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.employees,
		queryFn: () => firstValueFrom(this.gateway.employees()),
	}));
	/** Who is in the cycle comes from the employees and, opened from a wage notice, from the people it raises. */
	readonly unread = computed(() => unreadOf(this.employees, this.notice));
	readonly peopleKnown = computed(() => !!this.employees.data() && (!this.noticeId || !!this.notice.data()));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly plans = injectQuery(() => ({
		queryKey: PAYROLL_KEYS.incrementPlans,
		queryFn: () => firstValueFrom(this.gateway.incrementPlans()),
	}));

	readonly departments = computed(() =>
		[
			...new Set(
				(this.employees.data() ?? [])
					.filter((e) => !e.leftOn)
					.map((e) => e.department)
					.filter(Boolean),
			),
		].sort(),
	);

	/**
	 * Who is in the cycle: still employed (from a notice: whom it raises), at the store and in the department picked,
	 * joined before the day given.
	 */
	readonly people = computed(() =>
		(this.employees.data() ?? []).filter(
			(e) =>
				(this.noticeId ? this.raises().has(e.id) : !e.leftOn) &&
				(!this.store() || e.locationId === this.store()) &&
				(!this.department() || e.department === this.department()) &&
				(!this.joinedBefore() || e.joinedOn < this.joinedBefore()),
		),
	);

	ratingOf(e: EmployeeView): string {
		return this.ratings()[e.id] ?? this.bands()[1]?.rating ?? this.bands()[0]?.rating ?? '';
	}

	/** A row's %: typed over, else the band of its rating (by rating), else the plan's. */
	pctOf(e: EmployeeView): number {
		const typed = this.typedPct()[e.id];
		if (typed !== undefined) return typed;
		const raise = this.toLeast() ? this.raises().get(e.id) : undefined;
		if (raise) return raise.pct;
		if (this.kind() === 'rating') return this.bands().find((b) => b.rating === this.ratingOf(e))?.pct ?? 0;
		return this.pct();
	}

	private wayOf(e: EmployeeView): IncrementRowsInputValue['rows'][number]['way'] {
		const raise = this.toLeast() && this.typedPct()[e.id] === undefined ? this.raises().get(e.id) : undefined;
		if (raise) return { kind: 'heads', structure: raise.structure };
		return this.kind() === 'amount' && this.typedPct()[e.id] === undefined
			? { kind: 'amount', monthINR: this.amountMonth() }
			: { kind: 'percent', pct: this.pctOf(e) };
	}

	/** The cycle as the API takes it, for every person shown. */
	readonly input = computed((): IncrementRowsInputValue => ({
		from: this.from(),
		reason: this.reason().trim() || 'Increment cycle',
		rows: this.people().map((e) => {
			const own = this.ownStart(e.id);
			return {
				employeeId: e.id,
				way: this.wayOf(e),
				rating: this.ratingOf(e) || null,
				...(own ? { from: own } : {}),
			};
		}),
	}));

	readonly preview = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.all, 'increments', JSON.stringify(this.input())],
		queryFn: () => firstValueFrom(this.gateway.incrementsPreview(this.input())),
		enabled: this.people().length > 0 && this.fromOk(),
		placeholderData: keepPreviousData,
	}));

	rowOf(id: string) {
		return this.preview.data()?.find((r) => r.employeeId === id) ?? null;
	}

	blocked(id: string): boolean {
		return (this.rowOf(id)?.checks ?? []).some((c) => c.blocking);
	}

	/** Selected unless left out by hand or held by a blocking check. */
	selected(id: string): boolean {
		return !this.unselected()[id] && !this.blocked(id);
	}

	readonly chosen = computed(() => this.people().filter((e) => this.selected(e.id)));

	/** The cycle's cost a year for the rows selected (the budget); null until every one of them is worked out. */
	readonly yearCost = computed(() => {
		if (!this.peopleKnown()) return null;
		const rows = this.chosen().map((e) => this.rowOf(e.id));
		return rows.every((r) => r !== null)
			? rows.reduce((sum, r) => sum + r.ctcYearNewINR - r.ctcYearNowINR, 0)
			: null;
	});

	/** Another plan for everybody, or its figure: a notice's own raises give way to it. */
	setKind(kind: PlanKind): void {
		this.kind.set(kind);
		this.toLeast.set(false);
	}

	setPlanPct(value: unknown): void {
		this.pct.set(Number(value) || 0);
		this.toLeast.set(false);
	}

	setRating(id: string, rating: string): void {
		this.ratings.update((r) => ({ ...r, [id]: rating }));
		this.typedPct.update(({ [id]: _drop, ...rest }) => rest);
	}

	/** A row's % typed over; a cleared box goes back to the band or the plan's %. */
	setPct(id: string, value: unknown): void {
		if (value === '' || value === null || value === undefined)
			this.typedPct.update(({ [id]: _drop, ...rest }) => rest);
		else this.typedPct.update((t) => ({ ...t, [id]: Number(value) || 0 }));
	}

	toggle(id: string): void {
		this.unselected.update((u) => ({ ...u, [id]: !u[id] }));
	}

	setBand(index: number, fields: Partial<{ rating: string; pct: number }>): void {
		this.bands.update((b) => b.map((x, i) => (i === index ? { ...x, ...fields } : x)));
	}

	/** A new band, named by the next number not already used. */
	addBand(): void {
		this.bands.update((b) => {
			let n = b.length + 1;
			while (b.some((x) => x.rating === `R${n}`)) n++;
			return [...b, { rating: `R${n}`, pct: 0 }];
		});
	}

	/** The breakup on screen is of what is typed now, from a day that can be, and not one kept from before. */
	readonly current = computed(() => !!this.preview.data() && !this.preview.isPlaceholderData() && this.fromOk());

	removeBand(index: number): void {
		this.bands.update((b) => b.filter((_, i) => i !== index));
	}

	/** A saved plan, picked to reuse. */
	usePlan(id: string): void {
		const plan = this.plans.data()?.find((p) => p.id === id);
		if (!plan) return;
		this.plan = plan;
		this.planName.set(plan.name);
		this.setKind(plan.kind);
		this.bands.set(plan.bands.map((b) => ({ ...b })));
		this.pct.set(plan.pct);
		this.amountMonth.set(plan.amountMonthINR);
	}

	/** The copy a save under this name replaces: the plan on screen, else the one the page lists; null for a new name. */
	private copyOf(name: string): string | null {
		const named = (plan: IncrementPlan | null) => plan?.name.toLowerCase() === name.toLowerCase();
		const plan = named(this.plan) ? this.plan : this.plans.data()?.find(named);
		return plan?.updatedAt ?? null;
	}

	async savePlan(): Promise<void> {
		const name = this.planName().trim();
		try {
			this.plan = await firstValueFrom(
				this.gateway.saveIncrementPlan({
					name,
					kind: this.kind(),
					bands: this.bands(),
					pct: this.pct(),
					amountMonthINR: this.amountMonth(),
					expectedUpdatedAt: this.copyOf(name),
				}),
			);
			this.notifier.showSuccess(this.transloco.translate('inc_plan_saved'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.incrementPlans });
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		}
	}

	/** SR3's eye: the person's own Revise pay pop-up. */
	open(e: EmployeeView): void {
		const popup = this.modals.open(RevisePayPopup, { centered: true, size: 'xl' });
		(popup.componentInstance as RevisePayPopup).start(e);
	}

	readonly name = (id: string) => this.employees.data()?.find((e) => e.id === id)?.name ?? id;

	/**
	 * Extra-day arrears brief (3 Dec 2026, XA-D2): one choice for the cycle, asked when a selected row's rise reaches a
	 * month that paid an extra day from a day's pay; Back saves nothing.
	 */
	private async arrearsChoice(ids: ReadonlySet<string>): Promise<ArrearsOn | null | undefined> {
		const rows = this.chosen().flatMap((e) => {
			const row = this.rowOf(e.id);
			return row?.extraINR ? [{ e, row }] : [];
		});
		const [first] = rows;
		if (!first) return null;
		const popup = this.modals.open(ExtraDayArrearsPopup, { centered: true, size: 'lg' });
		(popup.componentInstance as ExtraDayArrearsPopup).start({
			people: rows.map(({ e, row }) => ({
				name: e.name,
				headsINR: row.arrearsINR,
				extraINR: row.extraINR,
				extraDays: row.extraDays,
			})),
			total: ids.size,
			from: this.from(),
			// The month the cycle's arrears go with, the same for every row; a cycle of one names it as Revise pay does.
			paidIn: first.row.paidIn,
		});
		return popup.result.then(
			(pick: ArrearsOn) => pick,
			() => undefined,
		);
	}

	async accept(): Promise<void> {
		const ids = new Set(this.chosen().map((e) => e.id));
		const all = this.input();
		const arrearsOn = await this.arrearsChoice(ids);
		if (arrearsOn === undefined) return;
		this.busy.set(true);
		try {
			const results = await firstValueFrom(
				this.gateway.acceptIncrements({
					...all,
					reason: this.reason().trim(),
					rows: all.rows.filter((r) => ids.has(r.employeeId)),
					...(arrearsOn ? { arrearsOn } : {}),
				}),
			);
			const failed = results.filter((r) => !r.ok);
			this.notifier.showSuccess(this.transloco.translate('inc_accepted', { n: results.length - failed.length }));
			for (const f of failed)
				this.notifier.showError(
					`${this.name(f.employeeId)}: ${payrollRefusal(f.problem ?? 'failed', this.transloco)}`,
				);
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}

	readonly exportSource = (): ExportSource | null => {
		const t = (key: string) => this.transloco.translate(key);
		return {
			fileName: `increments-${this.from()}`,
			title: t('payroll_increments'),
			area: 'accounts',
			filters: [{ label: t('rev_from'), date: this.from() }],
			header: [
				t('payroll_col_name'),
				t('inc_rating'),
				t('inc_ctc_now'),
				'%',
				t('inc_ctc_new'),
				t('inc_change_month'),
				t('inc_selected'),
			],
			rows: this.people().map((e) => {
				const r = this.rowOf(e.id);
				return [
					e.name,
					this.ratingOf(e),
					r?.ctcYearNowINR ?? null,
					r?.changePct ?? null,
					r?.ctcYearNewINR ?? null,
					r?.changeMonthINR ?? null,
					this.selected(e.id) ? t('yes') : t('no'),
				];
			}),
		};
	};
}
