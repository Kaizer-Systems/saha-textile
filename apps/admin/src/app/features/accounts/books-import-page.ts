import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { IMPORT_FILE_MAX_BYTES } from '@saha-textile/contracts/values';
import { addDays, financialYearOfDay, istDay } from '@saha-textile/core-domain/purchasing';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { BOOKS_IMPORT_KEYS, BooksImportGateway } from '@core/accounts/books-import.gateway';
import { refusalWords } from '@core/accounts/books-refusal';
import { yearStartMonth } from '@core/accounts/company-year';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { apiIssueParams, apiStatus, shortDate } from '@core/purchasing/purchasing-format';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { drCr, rupees } from '@features/accounts/ledger-helpers';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { DateBox } from '@shared/ui/date-box/date-box';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';

import type { BooksImport, ImportPreview, ImportRow, ImportSource, ImportStart } from '@saha-textile/contracts';

export const IMPORT_STEPS = ['source', 'match', 'check', 'done'] as const;
export type ImportStep = (typeof IMPORT_STEPS)[number];

/**
 * The next first day of a books year on or after a day, where a year's books usually start. The year starts in the
 * company's own month (Settings › Company, as `/me` sent it); no month is written here.
 */
export function nextYearStart(now = new Date(), startMonth = yearStartMonth()): string {
	const day = istDay(now);
	const year = financialYearOfDay(day, startMonth);
	return day === year.from ? day : addDays(year.to, 1);
}

/** A choice key: an existing ledger (`l:<id>`) or a new ledger in a group (`g:<key>`). */
export function choiceOf(key: string): { ledgerId: string | null; groupKey: string | null } {
	if (key.startsWith('l:')) return { ledgerId: key.slice(2), groupKey: null };
	if (key.startsWith('g:')) return { ledgerId: null, groupKey: key.slice(2) };
	return { ledgerId: null, groupKey: null };
}

/** Rows with a balance still to place once the person's choices are counted. */
export function stillToChoose(rows: readonly ImportRow[], chosen: Readonly<Record<string, string>>): number {
	return rows.filter((r) => r.openingPaise && r.how === 'choose' && !chosen[r.name]).length;
}

/**
 * Bring your books in (accounts brief I1, W1–W3): pick the program and the day the books start, read the file, match
 * its ledgers (choosing where the rest go), check, then bring them in as one opening journal. Nothing is saved until
 * "Bring in"; the import can be undone until a new entry is posted.
 */
@Component({
	selector: 'app-books-import-page',
	imports: [DateBox, PageWrapper, TranslocoModule, FormsModule, RouterLink, HasPermissionDirective, ReadFailed],
	templateUrl: './books-import-page.html',
})
export class BooksImportPage {
	private readonly gateway = inject(BooksImportGateway);
	private readonly ledger = inject(LedgerGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly notifier = inject(NotificationService);
	private readonly queries = inject(QueryClient);
	private readonly auth = inject(AuthStore);

	/** Undo turns the opening entry round, which the API takes from an Administrator who may also lock months. */
	readonly administrator = computed(() => this.auth.administrator());
	readonly steps = IMPORT_STEPS;
	readonly money = rupees;
	readonly balance = drCr;
	readonly step = signal<ImportStep>('source');
	readonly source = signal<ImportSource>('tally_xml');
	readonly start = signal<ImportStart>('year_start');
	readonly startOn = signal(nextYearStart());
	readonly locationId = signal('');
	readonly fileName = signal('');
	readonly text = signal('');
	readonly preview = signal<ImportPreview | null>(null);
	readonly chosen = signal<Record<string, string>>({});
	readonly onlyToCheck = signal(false);
	readonly done = signal<BooksImport | null>(null);
	readonly busy = signal(false);
	readonly imports = injectQuery(() => ({
		queryKey: BOOKS_IMPORT_KEYS.list,
		queryFn: () => firstValueFrom(this.gateway.list()),
	}));
	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.ledger.chart()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly rows = computed(() => {
		const all = this.preview()?.rows ?? [];
		return this.onlyToCheck() ? all.filter((r) => r.how === 'choose' || r.how === 'new') : all;
	});
	readonly withBalance = computed(() => (this.preview()?.rows ?? []).filter((r) => r.openingPaise !== 0).length);
	readonly toChoose = computed(() => stillToChoose(this.preview()?.rows ?? [], this.chosen()));
	readonly ledgers = computed(() => this.chart.data()?.ledgers.filter((l) => l.active !== false) ?? []);
	readonly groups = computed(() => this.chart.data()?.groups.filter((g) => !!g.systemKey) ?? []);

	day(date: string): string {
		return shortDate(date);
	}

	ourName(row: ImportRow): string {
		if (row.ledgerId) return this.chart.data()?.ledgers.find((l) => l.id === row.ledgerId)?.name ?? '';
		const group = this.chart.data()?.groups.find((g) => g.systemKey === row.groupKey);
		return group ? this.transloco.translate('import_new_in', { group: group.name }) : '';
	}

	choose(name: string, key: string): void {
		this.chosen.update((c) => ({ ...c, [name]: key }));
	}

	async read(event: Event): Promise<void> {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		// A file larger than one import takes is refused here in words, before it is read or anything is sent.
		if (file.size > IMPORT_FILE_MAX_BYTES) {
			input.value = '';
			this.fileName.set('');
			this.text.set('');
			this.tooLarge();
			return;
		}
		this.fileName.set(file.name);
		this.text.set(await file.text());
	}

	/** The one ceiling of an import, in megabytes, as the contract states it. */
	private tooLarge(): void {
		this.notifier.showError(
			this.transloco.translate('import_problem_file_too_large', {
				limit: IMPORT_FILE_MAX_BYTES / (1024 * 1024),
			}),
		);
	}

	private input() {
		return {
			source: this.source(),
			start: this.start(),
			startOn: this.startOn(),
			fileName: this.fileName(),
			text: this.text(),
		};
	}

	private problem(error: unknown): void {
		// A request the server or the proxy in front of it found too large carries no refusal of ours.
		if (apiStatus(error) === 413) return this.tooLarge();
		const { key, params } = refusalWords(error, 'import_problem_', (word, values) =>
			this.transloco.translate(word, values),
		);
		// The days a refusal names (the start day set on Settings › Company, the first entry) in the reader's words, and
		// its counts as numbers are written; a name stands as it came.
		const written = Object.fromEntries(
			Object.entries(apiIssueParams(error)).map(([name, value]) => [
				name,
				typeof value === 'number'
					? value.toLocaleString('en-IN')
					: /^\d{4}-\d{2}-\d{2}$/.test(value)
						? shortDate(value)
						: value,
			]),
		);
		this.notifier.showError(this.transloco.translate(key, { ...params, ...written }));
	}

	async check(): Promise<void> {
		this.busy.set(true);
		try {
			this.preview.set(await firstValueFrom(this.gateway.check(this.input())));
			this.chosen.set({});
			this.step.set('match');
		} catch (error) {
			this.problem(error);
		} finally {
			this.busy.set(false);
		}
	}

	async bringIn(): Promise<void> {
		this.busy.set(true);
		try {
			const choices = Object.entries(this.chosen()).map(([name, key]) => ({ name, ...choiceOf(key) }));
			this.done.set(
				await firstValueFrom(this.gateway.bringIn({ ...this.input(), locationId: this.locationId(), choices })),
			);
			this.step.set('done');
			this.notifier.showSuccess(this.transloco.translate('import_brought_in'));
			await this.queries.invalidateQueries({ queryKey: BOOKS_IMPORT_KEYS.list });
		} catch (error) {
			this.problem(error);
		} finally {
			this.busy.set(false);
		}
	}

	async undo(entry: BooksImport): Promise<void> {
		this.busy.set(true);
		try {
			await firstValueFrom(this.gateway.undo(entry.id));
			this.notifier.showSuccess(this.transloco.translate('import_undone'));
			await this.queries.invalidateQueries({ queryKey: BOOKS_IMPORT_KEYS.list });
		} catch (error) {
			this.problem(error);
		} finally {
			this.busy.set(false);
		}
	}
}
