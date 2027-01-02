import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { addDays, todayInIndia } from '@saha-textile/core-domain/days';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { ASSET_KEYS, AssetsGateway } from '@core/accounts/assets.gateway';
import { refusalSentence } from '@core/accounts/books-refusal';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees, toPaise, type JournalRow } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { RangeBox } from '@shared/ui/range-box/range-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { RecurringEntry } from '@saha-textile/contracts';

/** What an entry comes to: its debit lines, or nothing when the amounts are filled in when checked. */
export function entryAmount(entry: Pick<RecurringEntry, 'lines'>): number {
	return entry.lines.reduce((sum, l) => sum + l.debitPaise, 0);
}

/** Whether an entry's next day falls within a week of `today`. */
export function dueThisWeek(entry: Pick<RecurringEntry, 'nextOn' | 'active'>, today: string): boolean {
	return entry.active && entry.nextOn <= addDays(today, 7);
}

const blank = (): JournalRow => ({ ledgerId: '', locationId: '', debit: '', credit: '', narration: '' });

/**
 * Rent and recurring entries (accounts brief R5): each makes a voucher draft on its day for someone to check and post;
 * lines left at nothing are filled in then ("from last bill").
 */
@Component({
	selector: 'app-recurring-page',
	imports: [
		RangeBox,
		NumberDirective,
		PageWrapper,
		TranslocoModule,
		FormsModule,
		HasPermissionDirective,
		ReadFailed,
		Select2,
		Select2OptionDirective,
	],
	templateUrl: './recurring-page.html',
})
export class RecurringPage {
	private readonly gateway = inject(AssetsGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly modals = inject(NgbModal);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);

	readonly money = rupees;
	readonly amount = entryAmount;
	get today(): string {
		return todayInIndia();
	}
	readonly chips = ['all', 'week'] as const;
	readonly chip = signal<(typeof this.chips)[number]>('all');
	readonly entries = injectQuery(() => ({
		queryKey: ASSET_KEYS.recurring,
		queryFn: () => firstValueFrom(this.gateway.recurring()),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly ledgers = computed(() => (this.chart.data()?.ledgers ?? []).filter((l) => l.active !== false));
	readonly rows = computed(() =>
		(this.entries.data() ?? []).filter((e) => this.chip() === 'all' || dueThisWeek(e, this.today)),
	);
	/** How many entries each chip holds; none until they are read. */
	readonly counts = computed(() => {
		const entries = this.entries.data();
		return entries && { all: entries.length, week: entries.filter((e) => dueThisWeek(e, this.today)).length };
	});

	/** Entries with days that went by without their draft. */
	readonly missed = computed(() => (this.entries.data() ?? []).filter((e) => e.missedOn.length));

	// The add or change pop-up.
	readonly editing = signal<RecurringEntry | null>(null);
	readonly what = signal('');
	readonly party = signal('');
	readonly kind = signal<'journal' | 'payment'>('journal');
	readonly every = signal<'monthDay' | 'monthEnd'>('monthDay');
	readonly day = signal(1);
	readonly reverseNextDay = signal(false);
	readonly startOn = signal('');
	readonly endOn = signal('');
	readonly active = signal(true);
	readonly lines = signal<JournalRow[]>([blank(), blank()]);
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;

	dateText(date: string): string {
		return shortDate(date);
	}

	open(template: TemplateRef<unknown>, entry: RecurringEntry | null): void {
		this.editing.set(entry);
		this.what.set(entry?.what ?? '');
		this.party.set(entry?.party ?? '');
		this.kind.set(entry?.kind ?? 'journal');
		this.every.set(entry?.every ?? 'monthDay');
		this.day.set(entry?.day ?? 1);
		this.reverseNextDay.set(entry?.reverseNextDay ?? false);
		this.startOn.set(entry?.startOn ?? '');
		this.endOn.set(entry?.endOn ?? '');
		this.active.set(entry?.active ?? true);
		this.lines.set(
			entry
				? entry.lines.map((l) => ({
						ledgerId: l.ledgerId,
						locationId: l.locationId,
						debit: l.debitPaise ? String(l.debitPaise / 100) : '',
						credit: l.creditPaise ? String(l.creditPaise / 100) : '',
						narration: l.narration,
					}))
				: [blank(), blank()],
		);
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	setLine(index: number, patch: Partial<JournalRow>): void {
		this.lines.update((rows) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
	}

	addLine(): void {
		this.lines.update((rows) => [...rows, { ...blank(), locationId: rows.at(-1)?.locationId ?? '' }]);
	}

	removeLine(index: number): void {
		this.lines.update((rows) => (rows.length > 1 ? rows.filter((_, i) => i !== index) : rows));
	}

	/** The lines that name a ledger and a location; amounts may stay at nothing until checked. */
	readonly ready = computed(
		() =>
			this.what().trim().length >= 2 &&
			!!this.startOn() &&
			(!this.endOn() || this.endOn() >= this.startOn()) &&
			this.lines().some((l) => l.ledgerId && l.locationId) &&
			this.lines().every((l) => !l.ledgerId || l.locationId),
	);

	async save(): Promise<void> {
		const write = {
			what: this.what().trim(),
			party: this.party().trim(),
			kind: this.kind(),
			every: this.every(),
			day: this.day(),
			reverseNextDay: this.kind() === 'journal' && this.reverseNextDay(),
			startOn: this.startOn(),
			endOn: this.endOn() || null,
			active: this.active(),
			lines: this.lines()
				.filter((l) => l.ledgerId)
				.map((l) => ({
					ledgerId: l.ledgerId,
					locationId: l.locationId,
					debitPaise: toPaise(l.debit),
					creditPaise: toPaise(l.credit),
					narration: l.narration,
				})),
		};
		const editing = this.editing();
		await this.run(
			() =>
				editing
					? firstValueFrom(this.gateway.updateRecurring(editing.id, { ...write, version: editing.version }))
					: firstValueFrom(this.gateway.createRecurring(write)),
			'recurring_saved',
		);
	}

	async remove(entry: RecurringEntry): Promise<void> {
		await this.run(() => firstValueFrom(this.gateway.removeRecurring(entry.id)), 'recurring_removed');
	}

	/** A missed day: its draft is made now, dated that day, or the day is let go. */
	async answerMissed(entry: RecurringEntry, day: string, make: boolean): Promise<void> {
		await this.run(
			() => firstValueFrom(this.gateway.answerMissedDay(entry.id, { day, make, version: entry.version })),
			make ? 'recurring_draft_made' : 'recurring_day_let_go',
		);
	}

	private async run(work: () => Promise<unknown>, done: string): Promise<void> {
		this.busy.set(true);
		try {
			await work();
			this.notifier.showSuccess(this.transloco.translate(done));
			await this.queries.invalidateQueries({ queryKey: ASSET_KEYS.recurring });
			this.modal?.close();
		} catch (error) {
			this.notifier.showError(refusalSentence(error, 'recurring_problem_', this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
