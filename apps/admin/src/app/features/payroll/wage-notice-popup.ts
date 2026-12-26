import { Component, computed, inject, signal, viewChildren } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { todayInIndia } from '@saha-textile/core-domain/days';
import { wagesInForce, type SkillLevel } from '@saha-textile/core-domain/payroll-rules';
import { QueryClient, injectQuery, keepPreviousData } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { PAYROLL_KEYS, PayrollGateway } from '@core/accounts/payroll.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { DateBox } from '@shared/ui/date-box/date-box';

import { monthShortLabel, payrollRefusal } from './payroll-format';
import { SKILL_LEVELS, stateName, statesOf } from './payroll-rules-page';

import type {
	PayrollRulesVersion,
	StatePayrollRules,
	WageNoticePerson,
	WageNoticeView,
	WageNoticeWrite,
} from '@saha-textile/contracts';

/**
 * A State's minimum-wage notice, which may start in a month already paid: the new least pay by skill level, who is below
 * it and what each is owed for the months paid. Saving it raises nobody: it opens Increments filled in for them.
 */
@Component({
	selector: 'app-wage-notice-popup',
	imports: [TranslocoModule, FormsModule, DateBox],
	templateUrl: './wage-notice-popup.html',
})
export class WageNoticePopup {
	readonly active = inject(NgbActiveModal);
	private readonly gateway = inject(PayrollGateway);
	private readonly router = inject(Router);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly levels = SKILL_LEVELS;
	readonly stateName = stateName;
	readonly day = (iso: string) => shortDate(iso);
	readonly monthWords = (month: string) => monthShortLabel(month, this.transloco.getActiveLang());
	readonly inr = (rupees: number) => `₹${rupees.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

	/** Each State of the rules, as its newest version has it. */
	readonly states = signal<StatePayrollRules[]>([]);
	readonly state = signal('');
	readonly dated = signal('');
	readonly from = signal('');
	readonly number = signal('');
	/** The new least pay a month by skill level, in rupees; a level left empty keeps its figure. */
	readonly wages = signal<Partial<Record<SkillLevel, number>>>({});
	readonly busy = signal(false);
	private readonly dateBoxes = viewChildren(DateBox);

	/** The least pay in force today, for the line under each box. */
	private readonly now = computed(
		() =>
			wagesInForce(
				this.states().find(({ stateCode }) => stateCode === this.state())?.minimumWages,
				todayInIndia(),
			)?.levels ?? {},
	);
	nowOf(level: SkillLevel): string {
		const paise = this.now()[level];
		return paise ? this.inr(paise / 100) : '—';
	}

	/** Oldest version first, as the API lists them. */
	start(versions: readonly PayrollRulesVersion[]): void {
		const newest = new Map(versions.flatMap(statesOf).map((state) => [state.stateCode, state]));
		this.states.set([...newest.values()]);
		this.state.set(this.states()[0]?.stateCode ?? '');
	}

	setWage(level: SkillLevel, value: unknown): void {
		this.wages.update(({ [level]: _before, ...rest }) => {
			const rupees = Number(value) || 0;
			return rupees > 0 ? { ...rest, [level]: rupees } : rest;
		});
	}

	private readonly input = computed((): WageNoticeWrite => ({
		stateCode: this.state(),
		dated: this.dated(),
		number: this.number().trim(),
		from: this.from(),
		levels: Object.fromEntries(
			Object.entries(this.wages()).map(([level, rupees]) => [level, Math.round(rupees * 100)]),
		),
	}));

	readonly ready = computed(() => {
		const { stateCode, dated, number, from, levels } = this.input();
		return (
			!!stateCode &&
			!!dated &&
			!!number &&
			!!from &&
			Object.keys(levels).length > 0 &&
			!this.dateBoxes().some((box) => box.invalid())
		);
	});

	readonly preview = injectQuery(() => ({
		queryKey: [...PAYROLL_KEYS.all, 'wage-notice', 'preview', JSON.stringify(this.input())],
		queryFn: () => firstValueFrom(this.gateway.wageNoticePreview(this.input())),
		enabled: this.ready(),
		placeholderData: keepPreviousData,
	}));
	/** The list on screen is of what is typed now, and not one kept from before. */
	readonly current = computed(() => this.ready() && !!this.preview.data() && !this.preview.isPlaceholderData());

	/** Somebody Increments can raise; without one, saving only closes the window. */
	readonly raises = (view: WageNoticeView | undefined) => !!view?.people.some(({ raise }) => raise);
	readonly monthsOf = ({ raise, byHand }: WageNoticePerson) =>
		[...new Set([...(raise?.months ?? []), ...(byHand?.months ?? [])])].sort().map(this.monthWords).join(', ');

	async save(): Promise<void> {
		this.busy.set(true);
		try {
			const view = await firstValueFrom(this.gateway.saveWageNotice(this.input()));
			// Closed with its answer first: a success message dismisses every open pop-up.
			this.active.close(true);
			this.notifier.showSuccess(this.transloco.translate('wn_saved'));
			await this.queries.invalidateQueries({ queryKey: PAYROLL_KEYS.all });
			if (this.raises(view))
				await this.router.navigate(['/payroll/increments'], { queryParams: { notice: view.id } });
		} catch (error) {
			this.notifier.showError(payrollRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
