import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2UpdateEvent } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { AdminDatePipe } from '@core/i18n/admin-date.pipe';
import { NUMBERING_KEYS, NumberingGateway, numberingProblem } from '@core/orders/numbering.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { translatedOptions } from '@shared/ui/select/translated-options';

import { PaperBooks } from './paper-books';

import type {
	DocumentNumberingRow,
	DocumentNumberingView,
	NumberedDocumentType,
	NumberSeriesStanding,
	SeriesFormat,
} from '@saha-textile/contracts';

/** The order number and its children: shown with their examples, with no series of their own to edit here. */
const ORDER_ROWS = new Set<DocumentNumberingRow['type']>(['order', 'parcel', 'return', 'paymentRequest']);

/** One line of the table: a paper, its format and where it stands this year for each scope that counts it. */
interface SeriesLine {
	row: DocumentNumberingRow;
	type: NumberedDocumentType | null;
	/** `gst`, `books` or `never`: which year the count follows; null for the order number's rows. */
	yearRule: 'gst' | 'books' | 'never' | null;
	stands: NumberSeriesStanding[];
}

/**
 * Settings › Document numbering (numbering review, 23 Dec 2026, N6). Every numbered paper with who counts it, the
 * year its count follows, its format with an example, the last number issued and the next. The Administrator role
 * changes a format (the server checks it and shows the example as it is typed), sets a series' opening number for a
 * year until the series issues its first number in it, and answers the go-live question. Everyone else reads.
 */
@Component({
	selector: 'app-document-numbering',
	imports: [
		PageWrapper,
		TranslocoModule,
		FormsModule,
		Select2,
		NumberDirective,
		AdminDatePipe,
		NgTemplateOutlet,
		PaperBooks,
	],
	templateUrl: './document-numbering.html',
})
export class DocumentNumberingSettings {
	private readonly gateway = inject(NumberingGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly numbering = injectQuery(() => ({
		queryKey: NUMBERING_KEYS.view,
		queryFn: () => firstValueFrom(this.gateway.view()),
	}));
	readonly view = computed<DocumentNumberingView | null>(() => this.numbering.data() ?? null);

	/** The Administrator role with Edit Settings pages: the server asks for both. */
	readonly canEdit = computed(
		() => (this.view()?.administrator ?? false) && this.auth.permissions().includes('setting.edit'),
	);
	readonly busy = signal(false);

	readonly lines = computed<SeriesLine[]>(() => {
		const view = this.view();
		if (!view) return [];
		return view.rows.map((row) => {
			if (ORDER_ROWS.has(row.type)) return { row, type: null, yearRule: null, stands: [] };
			const type = row.type as NumberedDocumentType;
			return {
				row,
				type,
				yearRule: !row.resetsEachYear ? 'never' : row.gst ? 'gst' : 'books',
				stands: view.standings.filter((stand) => stand.type === type && stand.current),
			};
		});
	});

	/** A registration's GSTIN, for a series each registration counts; the company's line reads "Company". */
	gstinOf(id: string | null): string | null {
		return id ? (this.view()?.registrations.find((registration) => registration.id === id)?.gstin ?? id) : null;
	}

	/* ------------------------------------------------------------------------------------------ */
	/* The pop-up: one series' format and its opening numbers                                      */
	/* ------------------------------------------------------------------------------------------ */

	private modal: NgbModalRef | null = null;
	readonly editing = signal<SeriesLine | null>(null);
	readonly format = signal<SeriesFormat>({
		prefix: '',
		separator: '/',
		includeFinancialYear: true,
		digits: 6,
		reset: 'fy',
	});
	/** The server's answer for the format as typed: its example and why it could not be saved. */
	readonly example = signal('');
	readonly problems = signal<string[]>([]);
	private previewRun = 0;

	readonly separatorData = translatedOptions(() => [
		{ value: '/', label: '/' },
		{ value: '-', label: '-' },
	]);
	readonly resetData = translatedOptions(() => [
		{ value: 'fy', key: 'dn_reset_fy' },
		{ value: 'never', key: 'dn_reset_never' },
	]);

	/** The saved format of the series being edited. */
	private readonly saved = computed<SeriesFormat | null>(() => {
		const type = this.editing()?.type;
		return type ? (this.view()?.settings.series[type] ?? null) : null;
	});
	readonly formatChanged = computed(() => JSON.stringify(this.saved()) !== JSON.stringify(this.format()));

	open(template: TemplateRef<unknown>, line: SeriesLine): void {
		if (!line.type) return;
		this.editing.set(line);
		const saved = this.view()?.settings.series[line.type];
		if (saved) this.format.set({ ...saved });
		this.example.set(line.row.example);
		this.problems.set([]);
		const first = this.view()?.standings.find((stand) => stand.type === line.type && stand.current);
		this.openingRegistration.set(first?.gstRegistrationId ?? null);
		this.openingYear.set(first?.year ?? '');
		this.resetOpeningBoxes();
		this.modal = this.modals.open(template, { centered: true, size: 'lg' });
	}

	setFormat(change: Partial<SeriesFormat>): void {
		this.format.update((format) => ({ ...format, ...change }));
		void this.preview();
	}

	pickSeparator(event: Pick<Select2UpdateEvent, 'value'>): void {
		this.setFormat({ separator: event.value === '-' ? '-' : '/' });
	}

	pickReset(event: Pick<Select2UpdateEvent, 'value'>): void {
		this.setFormat({ reset: event.value === 'never' ? 'never' : 'fy' });
	}

	/** Asks the server how the format as typed would print and whether it could be saved; the last answer asked wins. */
	private async preview(): Promise<void> {
		const type = this.editing()?.type;
		if (!type) return;
		const run = ++this.previewRun;
		try {
			const answer = await firstValueFrom(this.gateway.preview({ type, format: this.format() }));
			if (run !== this.previewRun) return;
			this.example.set(answer.example);
			this.problems.set(answer.problems);
		} catch (error) {
			if (run !== this.previewRun) return;
			this.example.set('');
			this.problems.set([numberingProblem(error).key.replace('doc_numbering_err_', '')]);
		}
	}

	async saveFormat(): Promise<void> {
		const view = this.view();
		const type = this.editing()?.type;
		if (!view || !type || this.busy()) return;
		this.busy.set(true);
		try {
			const { order, parcel, paymentRequest, revision, series } = view.settings;
			const saved = await firstValueFrom(
				this.gateway.save({
					order,
					parcel,
					return: view.settings.return,
					paymentRequest,
					revision,
					series: { ...series, [type]: this.format() },
				}),
			);
			this.queryClient.setQueryData(NUMBERING_KEYS.view, saved);
			this.notifier.showSuccess(this.transloco.translate('dn_format_saved'));
			this.modal?.close();
		} catch (error) {
			this.fail(error);
		} finally {
			this.busy.set(false);
		}
	}

	/* ------------------------------------------------------------------------------------------ */
	/* Opening numbers                                                                              */
	/* ------------------------------------------------------------------------------------------ */

	readonly openingRegistration = signal<string | null>(null);
	readonly openingYear = signal('');
	readonly openingNumber = signal('');
	readonly openingNote = signal('');

	/** The registrations that count the series being edited (none for a series the company counts). */
	readonly registrationData = computed(() => {
		const type = this.editing()?.type;
		const ids = new Set(
			(this.view()?.standings ?? [])
				.filter((stand) => stand.type === type)
				.map((stand) => stand.gstRegistrationId),
		);
		return [...ids]
			.filter((id): id is string => id !== null)
			.map((id) => ({ value: id, label: this.gstinOf(id) as string }));
	});

	/** The years an opening number may be set for, as the series names them. */
	readonly yearData = translatedOptions(() => {
		const type = this.editing()?.type;
		const registration = this.openingRegistration();
		return (this.view()?.standings ?? [])
			.filter((stand) => stand.type === type && stand.gstRegistrationId === registration)
			.map((stand) =>
				stand.year === 'all'
					? { value: stand.year, key: 'dn_year_all' }
					: { value: stand.year, label: stand.year },
			);
	});

	/** Where the series stands for the registration and year chosen in the pop-up. */
	readonly stand = computed<NumberSeriesStanding | null>(() => {
		const type = this.editing()?.type;
		return (
			(this.view()?.standings ?? []).find(
				(stand) =>
					stand.type === type &&
					stand.gstRegistrationId === this.openingRegistration() &&
					stand.year === this.openingYear(),
			) ?? null
		);
	});

	private resetOpeningBoxes(): void {
		const opening = this.stand()?.opening;
		this.openingNumber.set(opening ? String(opening.lastNumber) : '');
		this.openingNote.set(opening?.note ?? '');
	}

	pickRegistration(event: Pick<Select2UpdateEvent, 'value'>): void {
		this.openingRegistration.set(typeof event.value === 'string' ? event.value : null);
		this.resetOpeningBoxes();
	}

	pickYear(event: Pick<Select2UpdateEvent, 'value'>): void {
		this.openingYear.set(typeof event.value === 'string' ? event.value : '');
		this.resetOpeningBoxes();
	}

	/**
	 * Sets the opening number, or corrects the one saved (over the number read here), for the registration and year
	 * chosen. The server refuses it once the series has issued in that year.
	 */
	async saveOpening(): Promise<void> {
		const type = this.editing()?.type;
		const stand = this.stand();
		const lastNumber = Number(this.openingNumber());
		if (!type || !stand || !lastNumber || this.busy()) return;
		this.busy.set(true);
		try {
			const saved = await firstValueFrom(
				this.gateway.setOpeningNumber({
					type,
					gstRegistrationId: stand.gstRegistrationId,
					year: stand.year,
					lastNumber,
					note: this.openingNote().trim(),
					replaces: stand.opening?.lastNumber ?? null,
				}),
			);
			this.notifier.showSuccess(this.transloco.translate('dn_opening_saved', { number: saved.nextNumber }));
			await this.queryClient.invalidateQueries({ queryKey: NUMBERING_KEYS.view });
		} catch (error) {
			this.fail(error);
			// Someone else may have set it, or the series may have started: show what is saved now.
			await this.queryClient.invalidateQueries({ queryKey: NUMBERING_KEYS.view });
			this.resetOpeningBoxes();
		} finally {
			this.busy.set(false);
		}
	}

	/* ------------------------------------------------------------------------------------------ */
	/* The go-live answer                                                                           */
	/* ------------------------------------------------------------------------------------------ */

	async confirm(answer: 'starts_at_one' | 'opening_numbers'): Promise<void> {
		const view = this.view();
		if (!view || this.busy()) return;
		this.busy.set(true);
		try {
			const saved = await firstValueFrom(
				this.gateway.confirmOpening({ answer, revision: view.settings.revision }),
			);
			this.queryClient.setQueryData(NUMBERING_KEYS.view, saved);
			this.notifier.showSuccess(this.transloco.translate('dn_confirm_saved'));
		} catch (error) {
			this.fail(error);
			await this.queryClient.invalidateQueries({ queryKey: NUMBERING_KEYS.view });
		} finally {
			this.busy.set(false);
		}
	}

	private fail(error: unknown): void {
		const problem = numberingProblem(error);
		this.notifier.showError(this.transloco.translate(problem.key, problem.params));
	}
}
