import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { FILE_IMPORT_PAGE } from '@saha-textile/contracts/values';
import { formatCount } from '@saha-textile/core-domain/languages';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { refusalSentence } from '@core/accounts/books-refusal';
import { FILE_IMPORT_KEYS, FileImportsGateway } from '@core/file-imports/file-imports.gateway';
import { importKind } from '@core/file-imports/import-kinds';
import { ImportRuns } from '@core/file-imports/import-runs';
import { everyRow } from '@core/lists/every-row';
import { shortDateTime, signedRupees } from '@core/purchasing/purchasing-format';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { ExportMenu, type ExportSource } from '@shared/ui/export-menu/export-menu';
import { Pagination } from '@shared/ui/pagination/pagination';

import type { FileImportMark, FileImportRow, FileImportRowsShown, FileImportView } from '@saha-textile/contracts';

/**
 * An amount as it is being typed: below nil it is `back`. `saw` is when the answer that stood there was given, null where
 * there was none: what is typed is never saved over another one that somebody else gave meanwhile.
 */
interface Typed {
	readonly amount: string;
	readonly back: boolean;
	readonly saw: string | null;
}
const NOTHING_TYPED: Typed = { amount: '', back: false, saw: null };

/** `all` without `key`. */
function without<Value>(all: ReadonlyMap<number, Value>, key: number): ReadonlyMap<number, Value> {
	return new Map([...all].filter(([one]) => one !== key));
}

/**
 * The rows of a file that somebody should look at: what the file says, what is wrong with it and how the row comes in. Those
 * that wait for an answer stand first, with a box for it; any other can be put right too, until the file is brought in.
 */
@Component({
	selector: 'app-import-rows',
	imports: [ExportMenu, FormsModule, NumberDirective, Pagination, TranslocoModule],
	templateUrl: './import-rows.html',
})
export class ImportRows {
	private readonly gateway = inject(FileImportsGateway);
	private readonly runs = inject(ImportRuns);
	private readonly queries = inject(QueryClient);
	private readonly transloco = inject(TranslocoService);

	readonly file = input.required<FileImportView>();

	readonly pageSize = FILE_IMPORT_PAGE;
	readonly when = shortDateTime;
	readonly show = signal<FileImportRowsShown>('all');
	readonly page = signal(1);
	readonly kind = computed(() => importKind(this.file()));
	readonly mayAnswer = computed(() => this.file().state === 'placing');

	private readonly asked = (page: number, show: FileImportRowsShown) =>
		firstValueFrom(this.gateway.rows(this.file().id, page, show));
	private readonly part = (page: number, show: FileImportRowsShown) => ({
		queryKey: [...FILE_IMPORT_KEYS.rows(this.file().id), show, page],
		queryFn: () => this.asked(page, show),
	});
	readonly list = injectQuery(() => ({
		...this.part(this.page(), this.show()),
		placeholderData: keepPreviousData,
	}));

	/** The buttons above the list, each with how many rows it shows; one without a row isn't there. */
	readonly chips = computed(() => {
		const { open } = this.file();
		const { listed, needed } = this.list.data() ?? { listed: this.file().listed, needed: open };
		const chips: readonly { show: FileImportRowsShown; word: string; rows: number }[] = [
			{ show: 'all', word: 'all', rows: listed },
			{ show: 'open', word: 'import_to_answer', rows: open },
			{ show: 'answered', word: 'import_answered', rows: needed - open },
			{ show: 'marked', word: 'import_only_marked', rows: listed - needed },
		];
		return chips.filter(({ show, rows }) => rows > 0 || show === this.show());
	});

	/** What is typed for a row and not saved yet, which rows are being saved, and why one wasn't. */
	readonly typed = signal<ReadonlyMap<number, Typed>>(new Map());
	readonly saving = signal<ReadonlySet<number>>(new Set());
	readonly problems = signal<ReadonlyMap<number, string>>(new Map());

	count(rows: number): string {
		return formatCount(rows, this.transloco.getActiveLang());
	}

	look(show: FileImportRowsShown, page = 1): void {
		this.show.set(show);
		this.page.set(page);
	}

	/** What is wrong with it: the marks the file gave it, and those that came up when it was looked up. */
	marks({ marks, found }: FileImportRow): readonly FileImportMark[] {
		return [...marks, ...found];
	}

	/** A mark in words; one this page has none for is a problem all the same. */
	wrong({ code }: FileImportMark): string {
		const key = `import_mark_${code}`;
		const words = this.transloco.translate(key);
		return words === key ? this.transloco.translate('import_problem_unknown') : words;
	}

	money(row: FileImportRow): string {
		const amount = this.kind().amount(row);
		return amount === null ? '—' : signedRupees(amount);
	}

	/** Whether the row has its box: it waits for an answer, or its pencil was pressed. */
	asks({ row, needs, answer }: FileImportRow): boolean {
		return this.mayAnswer() && (this.typed().has(row) || (needs && !answer));
	}

	/** Whether the amount that stands is shown: without a box, or beside one whose amount was refused. */
	stands(row: FileImportRow): boolean {
		return !this.asks(row) || (row.answer !== null && this.problems().has(row.row));
	}

	typedOf({ row }: FileImportRow): Typed {
		return this.typed().get(row) ?? NOTHING_TYPED;
	}

	edit(row: FileImportRow): void {
		const amount = this.kind().amount(row) ?? 0;
		this.type(row, { amount: amount ? String(Math.abs(amount)) : '', back: amount < 0 });
	}

	type(row: FileImportRow, changes: Partial<Typed>): void {
		const begun = this.typed().get(row.row) ?? { ...NOTHING_TYPED, saw: row.answer?.at ?? null };
		this.typed.update((all) => new Map(all).set(row.row, { ...begun, ...changes }));
	}

	/** Leaving the box and its choice saves; going from one of them to the other doesn't. */
	leave(row: FileImportRow, { relatedTarget, currentTarget }: FocusEvent): Promise<void> {
		const stays =
			currentTarget instanceof Element && relatedTarget instanceof Node && currentTarget.contains(relatedTarget);
		return stays ? Promise.resolve() : this.save(row);
	}

	async save(row: FileImportRow): Promise<void> {
		const typed = this.typed().get(row.row);
		if (!typed || this.saving().has(row.row)) return;
		const size = typed.amount.trim() === '' ? Number.NaN : Number(typed.amount);
		const amountINR = typed.back ? -size : size;
		// Nothing that is an amount, or the one that stands there already: the row stays as it was.
		if (!Number.isFinite(size) || amountINR === this.kind().amount(row)) {
			this.typed.update((all) => without(all, row.row));
			return;
		}
		this.saving.update((all) => new Set(all).add(row.row));
		this.problems.update((all) => without(all, row.row));
		try {
			const { id } = this.file();
			const given = { says: { amountINR }, expectedUpdatedAt: typed.saw };
			this.runs.take(await firstValueFrom(this.gateway.answer(id, row.row, given)));
			await this.queries.invalidateQueries({ queryKey: FILE_IMPORT_KEYS.rows(id) });
			this.typed.update((all) => without(all, row.row));
		} catch (error) {
			const why = refusalSentence(error, 'file_import_problem_', this.transloco);
			// What stands there now is shown beside what was typed, and a second press is meant for that.
			const now = await this.asItStands(row.row).catch(() => undefined);
			if (now) {
				const saw = now.answer?.at ?? null;
				this.typed.update((all) => new Map(all).set(row.row, { ...typed, saw }));
			}
			this.problems.update((all) => new Map(all).set(row.row, why));
		} finally {
			this.saving.update((all) => new Set([...all].filter((one) => one !== row.row)));
		}
	}

	/**
	 * A row as it stands now. Somebody else's answer may have taken it out of the list that is shown: then all rows are
	 * shown, at the page where it is.
	 */
	private async asItStands(row: number): Promise<FileImportRow | undefined> {
		await this.runs.lookAt(this.file().id);
		const shown = await this.queries.fetchQuery({ ...this.part(this.page(), this.show()), staleTime: 0 });
		const here = shown.rows.find((one) => one.row === row);
		if (here) return here;
		for (let page = 1; ; page += 1) {
			const { rows } = await this.asked(page, 'all');
			const there = rows.find((one) => one.row === row);
			if (there) this.look('all', page);
			if (there || rows.length < this.pageSize) return there;
		}
	}

	/** The rows of the button that is pressed, all pages of them. */
	readonly exportSource = async (): Promise<ExportSource | null> => {
		const say = (key: string, params?: Record<string, string>): string => this.transloco.translate(key, params);
		const { file, startedAt } = this.file();
		const show = this.show();
		const names = new Map<string, string>();
		const rows = await everyRow(
			async (page) => {
				const part = await this.asked(page, show);
				for (const [id, name] of Object.entries(part.names)) names.set(id, name);
				return part;
			},
			({ row }) => String(row),
			{ waits: true },
		);
		if (!rows.length) return null;
		const { knownBy, known, amount } = this.kind();
		return {
			fileName: `${file.name.replace(/\.[^.]*$/, '')}_${startedAt.slice(0, 10)}`,
			title: `${say(this.kind().title)} · ${file.name}`,
			filters: this.chips()
				.filter((chip) => chip.show === show)
				.map(({ word }) => ({ label: say('import_rows_tab'), value: say(word) })),
			header: [
				'import_col_row',
				knownBy,
				'import_col_says',
				'import_col_wrong',
				'import_comes_in',
				'import_answered',
			].map((key) => say(key)),
			kinds: { 4: 'money' },
			rows: rows.map((row) => [
				row.number,
				known(row),
				this.marks(row)
					.map(({ said }) => said)
					.join('; '),
				this.marks(row)
					.map((mark) => this.wrong(mark))
					.join('; '),
				amount(row),
				row.answer ? `${names.get(String(row.answer.by)) ?? '—'}, ${shortDateTime(row.answer.at)}` : '',
			]),
		};
	};
}
