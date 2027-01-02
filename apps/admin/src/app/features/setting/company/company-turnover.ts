import { DOCUMENT } from '@angular/common';
import { Component, computed, effect, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { lostCodeOf } from '@saha-textile/http-transport';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { COMPANY_KEYS, CompanyGateway } from '@core/company/company.gateway';
import { limitSaid } from '@core/company/limit-said';
import { dateRefusal } from '@core/date-rules/date-refusal';
import { RupeesPipe, ShortDatePipe, apiProblem } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { revealOpened } from '@shared/utils/reveal-opened';

import type { EInvoiceByTurnover, TurnoverRow } from '@saha-textile/contracts';

/** The refusals with words of their own on this page; any other failure keeps the page's general line. */
const REFUSALS: readonly string[] = ['company_profile_changed', 'company_profile_needed', 'company_edit_needed'];

/** The years by their runs: "2017-18 to 2022-23 and 2024-25". */
function yearsSaid(years: readonly string[], span: (from: string, to: string) => string, lang: string): string {
	const runs: [string, string][] = [];
	for (const year of years) {
		const last = runs.at(-1);
		if (last && Number(year.slice(0, 4)) === Number(last[1].slice(0, 4)) + 1) last[1] = year;
		else runs.push([year, year]);
	}
	return new Intl.ListFormat(lang === 'en' ? 'en-IN' : lang, { type: 'conjunction' }).format(
		runs.map(([from, to]) => (from === to ? from : span(from, to))),
	);
}

interface Typed {
	business: string;
	profession: string;
	/** The copy the boxes were opened on: the company's `updatedAt`, and when the year was confirmed in it, if it was. */
	openedOn: { updatedAt: string | null; confirmedAt: string | null };
}

/**
 * Settings › Company › Turnover by year (SA-02, MC-01, NB-40): a row a year with the turnover of the whole PAN, business
 * and profession apart, and who confirmed it and when. A year with no figure yet has its two boxes and Confirm; a
 * confirmed one is corrected with the pencil and confirmed again. Last year's figure decides this year's TDS; whether
 * e-invoices are needed goes by every year since GST began, so the card names the ones nobody confirmed while no other
 * year settles it. "Add an earlier year" puts a year before those shown at the bottom, back to GST's first; it is on this
 * page only until it is confirmed. A confirmation saves the company's own record, so it waits while the page above holds something not
 * saved yet (`locked`): the page reads itself again after it.
 */
@Component({
	selector: 'app-company-turnover',
	templateUrl: './company-turnover.html',
	imports: [FormsModule, NumberDirective, RupeesPipe, ShortDatePipe, TranslocoModule],
})
export class CompanyTurnover {
	private readonly gateway = inject(CompanyGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly document = inject(DOCUMENT);

	/** The page's own form holds changes not saved yet. */
	readonly locked = input(false);
	readonly canEdit = computed(() => this.auth.permissions().includes('company.edit'));
	readonly query = injectQuery(() => ({
		queryKey: COMPANY_KEYS.turnover,
		queryFn: () => firstValueFrom(this.gateway.turnover()),
	}));
	readonly typed = signal<ReadonlyMap<string, Typed>>(new Map());
	/** The confirmed years being corrected. */
	readonly editing = signal<ReadonlySet<string>>(new Set());
	readonly saving = signal(false);
	/** The oldest year added to the table and not confirmed yet; the ones between it and the last row stand there too. */
	private readonly addedTo = signal<string | null>(null);
	readonly rows = computed<TurnoverRow[]>(() => {
		const { rows = [], earlier = [] } = this.query.data() ?? {};
		const to = this.addedTo();
		const added = to === null ? [] : earlier.filter((year) => year >= to);
		return [...rows, ...added.map((financialYear) => ({ financialYear, record: null, confirmedByName: null }))];
	});
	/** The next year "Add an earlier year" puts below the last one; none once GST's first year stands there. */
	readonly nextEarlier = computed(() => {
		const to = this.addedTo();
		return this.query.data()?.earlier.find((year) => to === null || year < to) ?? null;
	});

	constructor() {
		// The worklist's row lands on this card.
		if (inject(ActivatedRoute).snapshot.queryParamMap.get('open') !== 'turnover') return;
		let shown = false;
		effect(() => {
			if (shown || !this.query.data()) return;
			shown = true;
			revealOpened(this.document, 'co_turnover', { block: 'start' });
		});
	}

	/** What the years say about e-invoices, by the limit and the first year the API read from the law's data. */
	eInvoice({ needed, limitINR, since, missingYears }: EInvoiceByTurnover): { key: string; params: object } {
		const say = (key: string, params: object) => this.transloco.translate<string>(key, { ...params });
		const answer = needed ? 'needed' : missingYears.length ? 'unknown' : 'not_needed';
		return {
			key: `co_turnover_einvoice_${answer}`,
			params: {
				since,
				limit: limitSaid(limitINR, say),
				years: yearsSaid(
					missingYears,
					(from, to) => say('co_turnover_span', { from, to }),
					this.transloco.getActiveLang(),
				),
			},
		};
	}

	/** Whether a year's row has its boxes: one nobody confirmed, or one being corrected, for who may save it. */
	open(row: TurnoverRow): boolean {
		return this.canEdit() && (!row.record || this.editing().has(row.financialYear));
	}

	addEarlier(): void {
		this.addedTo.update((to) => this.nextEarlier() ?? to);
	}

	of({ financialYear, record }: TurnoverRow): Typed {
		const openedOn = {
			updatedAt: this.query.data()?.updatedAt ?? null,
			confirmedAt: record?.confirmedAt ?? null,
		};
		return this.typed().get(financialYear) ?? { business: '', profession: '0', openedOn };
	}

	type(row: TurnoverRow, change: Partial<Omit<Typed, 'openedOn'>>): void {
		this.typed.update((map) => new Map(map).set(row.financialYear, { ...this.of(row), ...change }));
	}

	/** Both figures typed: nought is a figure, an empty box is not. */
	ready(row: TurnoverRow): boolean {
		const { business, profession } = this.of(row);
		return [business, profession].every((text) => text.trim() !== '' && Number.isFinite(Number(text)));
	}

	edit(row: TurnoverRow): void {
		const { record, financialYear } = row;
		if (!record) return;
		this.type(row, { business: String(record.businessINR), profession: String(record.professionINR) });
		this.editing.update((set) => new Set(set).add(financialYear));
	}

	/** Leaves a correction; the confirmed figures stay. */
	leave({ financialYear }: TurnoverRow): void {
		this.editing.update((set) => new Set([...set].filter((year) => year !== financialYear)));
		this.typed.update((map) => new Map([...map].filter(([year]) => year !== financialYear)));
	}

	async confirm(row: TurnoverRow): Promise<void> {
		const status = this.query.data();
		if (!status || this.saving() || this.locked() || !this.open(row) || !this.ready(row)) return;
		const { business, profession, openedOn } = this.of(row);
		// Another year's confirmation leaves these boxes as good as they were; a newer figure for this year doesn't, and
		// the API refuses them by the copy they were opened on.
		const same = (row.record?.confirmedAt ?? null) === openedOn.confirmedAt;
		this.saving.set(true);
		try {
			await firstValueFrom(
				this.gateway.confirmTurnover({
					financialYear: row.financialYear,
					businessINR: Number(business),
					professionINR: Number(profession),
					note: row.record?.note ?? '',
					expectedUpdatedAt: same ? status.updatedAt : openedOn.updatedAt,
				}),
			);
			// This card's own query sits under the profile's key, so both are read again.
			await this.queryClient.invalidateQueries({ queryKey: COMPANY_KEYS.profile });
			this.leave(row);
			this.notifier.showSuccess(this.transloco.translate('co_turnover_confirmed', { year: row.financialYear }));
		} catch (error) {
			this.notifier.showError(this.refused(error));
		} finally {
			this.saving.set(false);
		}
	}

	private refused(error: unknown): string {
		const lost = lostCodeOf(error);
		if (lost) return this.transloco.translate(lost);
		const wrongYear = dateRefusal(error, (key, params) => this.transloco.translate(key, params ?? {}));
		if (wrongYear) return wrongYear;
		const code = apiProblem(error, '');
		return this.transloco.translate(REFUSALS.includes(code) ? `co_problem_${code}` : 'company_save_failed');
	}
}
