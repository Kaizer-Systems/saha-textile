import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BanksGateway } from '@core/accounts/banks.gateway';
import { refusalCode } from '@core/accounts/books-refusal';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { LOCATION_KEYS, LocationsGateway, worksAtRows } from '@core/locations/locations.gateway';
import { shortDate } from '@core/purchasing/purchasing-format';
import { type JournalRow, journalChecks, rupees, toPaise } from '@features/accounts/ledger-helpers';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import { reconcileProblem } from './reconcile-problem';

import type { DraftLine, ReconcilePeriod, ReconcileRow } from '@saha-textile/contracts';

/** What the reconcile page hands the popup: the line with its draft, the period it was shown for, and L2's switch. */
export interface DraftEditStart {
	bankAccountId: string;
	line: ReconcileRow;
	period: ReconcilePeriod;
	/** L2: the Location column only when the company has more than one location. */
	showLocation: boolean;
}

/** A draft line as the form holds it: rupees typed, as in Accounts › Vouchers › New voucher. */
const formRow = (line: DraftLine): JournalRow => ({
	ledgerId: line.ledgerId,
	locationId: line.locationId,
	debit: line.debitPaise ? (line.debitPaise / 100).toFixed(2) : '',
	credit: line.creditPaise ? (line.creditPaise / 100).toFixed(2) : '',
	narration: '',
});

/**
 * Refunds brief D1 "Edit before confirming" (picture c3): the draft's lines in the New voucher lines, filled in. Any
 * ledger open to hand entries (and those the draft already had), any split, a narration; the location is filled from
 * the bank account's and changeable (L2). Confirm posts the entry as left here and matches the bank line; the API
 * checks the bank's ledger still carries the line's amount.
 */
@Component({
	selector: 'app-draft-edit-popup',
	templateUrl: './draft-edit-popup.html',
	imports: [NumberDirective, TranslocoModule, FormsModule],
})
export class DraftEditPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(BanksGateway);
	private readonly ledgerGateway = inject(LedgerGateway);
	private readonly locationsGateway = inject(LocationsGateway);

	readonly start$ = signal<DraftEditStart | null>(null);
	readonly rows = signal<JournalRow[]>([]);
	readonly narration = signal('');
	/** The ledgers the draft already had (input GST, a clearing), offered even when closed to hand entries. */
	private readonly drafted = signal<ReadonlySet<string>>(new Set());
	/** The bank account's location, where an added line starts (L2). */
	private readonly bankAt = signal('');
	readonly busy = signal(false);
	readonly problem = signal<{ key: string; params: Record<string, string> } | null>(null);
	readonly rupees = rupees;

	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledgerGateway.chart()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	/** Ledgers open to hand entries, and the ones the draft already had (input GST, a clearing). */
	readonly ledgers = computed(() =>
		(this.chart.data()?.ledgers ?? [])
			.filter((l) => l.active && (l.handPosting || this.drafted().has(l.id)))
			.sort((a, b) => a.name.localeCompare(b.name)),
	);
	/** Where a line may be booked: active, and a location the person works at. */
	readonly activeLocations = computed(() => worksAtRows(this.locations.data() ?? []));
	readonly checks = computed(() => journalChecks(this.rows(), []));
	readonly ready = computed(() => {
		const c = this.checks();
		return c.balanced && c.enoughLines && c.locationsSet && !c.bothSides;
	});

	start(start: DraftEditStart): void {
		this.start$.set(start);
		const draft = start.line.draft as NonNullable<ReconcileRow['draft']>;
		this.rows.set(draft.lines.map(formRow));
		this.narration.set(draft.narration);
		this.drafted.set(new Set(draft.lines.map((l) => l.ledgerId)));
		// The bank's own line is always the draft's last.
		this.bankAt.set((draft.lines.at(-1) as DraftLine).locationId);
	}

	/** The bank line as the popup names it: its words and its money, in or out. */
	lineMoney(line: Pick<ReconcileRow, 'inPaise' | 'outPaise'>): { key: string; amount: string } {
		return line.inPaise
			? { key: 'bank_draft_in', amount: rupees(line.inPaise) }
			: { key: 'bank_draft_out', amount: rupees(line.outPaise) };
	}

	day(date: string): string {
		return shortDate(date);
	}

	setRow(index: number, patch: Partial<JournalRow>): void {
		this.rows.update((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
	}

	/** Any split: another line, at the bank account's location (the draft's bank line's). */
	addRow(): void {
		const at = this.bankAt();
		this.rows.update((rows) => [...rows, { ledgerId: '', locationId: at, debit: '', credit: '', narration: '' }]);
	}

	removeRow(index: number): void {
		this.rows.update((rows) => rows.filter((_, i) => i !== index));
	}

	async confirm(): Promise<void> {
		const start = this.start$();
		if (!start || !this.ready()) return;
		this.busy.set(true);
		this.problem.set(null);
		try {
			const lines = this.rows()
				.filter((row) => row.ledgerId && (toPaise(row.debit) || toPaise(row.credit)))
				.map((row) => ({
					ledgerId: row.ledgerId,
					locationId: row.locationId,
					debitPaise: toPaise(row.debit),
					creditPaise: toPaise(row.credit),
				}));
			await firstValueFrom(
				this.gateway.confirmDraft(start.bankAccountId, start.line.id, {
					...start.period,
					lines,
					narration: this.narration().trim() || null,
				}),
			);
			this.modal.close(true);
		} catch (error) {
			this.problem.set(reconcileProblem(refusalCode(error)));
		} finally {
			this.busy.set(false);
		}
	}
}
