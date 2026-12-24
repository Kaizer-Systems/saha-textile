import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, convertToParamMap, type ParamMap } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import {
	editTaxLines,
	taxHeadOf,
	type EditTaxFrom,
	type EditTaxResult,
} from '@saha-textile/core-domain/edit-tax-lines';
import { injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query-experimental';
import { firstValueFrom, map } from 'rxjs';

import { cashShortWords } from '@core/accounts/books-refusal';
import { LEDGER_KEYS, LedgerGateway } from '@core/accounts/ledger.gateway';
import { LOCATION_KEYS, LocationsGateway, worksAtRows } from '@core/locations/locations.gateway';
import { apiIssueParams, shortDate } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { DocumentLockBanner } from '@shared/components/document-lock/document-lock';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { PeriodPicker, type PeriodChoice } from '@shared/ui/period-picker/period-picker';

import { type JournalRow, journalChecks, rupees, toPaise } from './ledger-helpers';

import type {
	BookPart,
	JournalVoucherWrite,
	VoucherAttachment,
	VoucherDraftWrite,
	VoucherKind,
} from '@saha-textile/contracts';

const today = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const blankRow = (locationId = ''): JournalRow => ({ ledgerId: '', locationId, debit: '', credit: '', narration: '' });
/** Paise as the rupees a box shows: blank for none. */
const typed = (paise: number): string => (paise ? String(paise / 100) : '');
/** A row as a journal line, its rupees in paise. */
const lineOf = (row: JournalRow) => ({
	ledgerId: row.ledgerId,
	locationId: row.locationId,
	debitPaise: toPaise(row.debit),
	creditPaise: toPaise(row.credit),
});
type HandKind = Exclude<VoucherKind, 'opening' | 'document'>;

/**
 * A voucher started from a bank statement line (accounts brief BA7 "+"): a receipt for money in or a payment for money
 * out, on the line's day, with its amount on the bank's ledger and its words; the other side is for the person to pick.
 */
export function bankLineStart(
	params: ParamMap,
): { kind: HandKind; date: string; narration: string; rows: JournalRow[] } | null {
	const ledgerId = params.get('bankLedger');
	const amount = Number(params.get('amount'));
	if (!ledgerId || !(amount > 0)) return null;
	const into = params.get('way') === 'in';
	const locationId = params.get('location') ?? '';
	return {
		kind: into ? 'receipt' : 'payment',
		date: params.get('date') ?? today(),
		narration: params.get('narration') ?? '',
		rows: [
			{
				...blankRow(locationId),
				ledgerId,
				debit: into ? String(amount) : '',
				credit: into ? '' : String(amount),
			},
			blankRow(locationId),
		],
	};
}

/** How a contra's deposit slip is kept on its bank line, so a saved draft opens with it. */
const SLIP = 'Deposit slip ';

/** A contra draft's fields from its lines: the debit line is To, the credit line From. */
export function contraOf(rows: readonly JournalRow[]): { from: string; to: string; amount: string; slip: string } {
	const to = rows.find((row) => row.debit);
	const from = rows.find((row) => row.credit);
	return {
		from: from?.ledgerId ?? '',
		to: to?.ledgerId ?? '',
		amount: to?.debit ?? '',
		slip: to?.narration.startsWith(SLIP) ? to.narration.slice(SLIP.length) : '',
	};
}

/**
 * Accounts › Vouchers › New or a saved draft (accounts brief Q3, Q4, as drawn): date, kind, an optional reversal
 * date, attached files, the lines with ledger and location, and the checks before Post. Save draft keeps a
 * half-filled voucher with no number; posting it removes the draft. Only ledgers open to hand entries are offered.
 * E1 (route `vouchers/:id/edit`): the same lines filled from a posted voucher, a reason, and Save makes its next
 * version under the same number; one person holds it at a time (the document lock), and a save over a version
 * someone else replaced is refused with "reload".
 */
@Component({
	selector: 'app-voucher-form',
	imports: [NumberDirective, PageWrapper, TranslocoModule, FormsModule, DocumentLockBanner, PeriodPicker],
	templateUrl: './voucher-form.html',
})
export class VoucherFormPage {
	private readonly gateway = inject(LedgerGateway);
	private readonly locationsGateway = inject(LocationsGateway);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly router = inject(Router);
	private readonly modals = inject(NgbModal);

	/** The draft being finished (route `vouchers/drafts/:id`), or null for a new voucher. */
	readonly draftId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('draftId'))), {
		initialValue: null,
	});
	/** The posted voucher being edited into its next version (route `vouchers/:id/edit`), or null. */
	readonly editId = toSignal(inject(ActivatedRoute).paramMap.pipe(map((p) => p.get('id'))), {
		initialValue: null,
	});
	readonly editing = injectQuery(() => ({
		queryKey: LEDGER_KEYS.voucher(this.editId() ?? ''),
		queryFn: () => firstValueFrom(this.gateway.voucher(this.editId() as string)),
		enabled: !!this.editId(),
	}));
	/** E1: why the voucher changes, five letters or more. */
	readonly reason = signal('');
	/** This person holds the voucher for editing (a new voucher is always theirs). */
	readonly lockHeld = signal(true);
	private draftUpdatedAt: string | null = null;
	readonly draftBy = signal('');
	readonly attachments = signal<VoucherAttachment[]>([]);
	readonly savingDraft = signal(false);
	readonly draft = injectQuery(() => ({
		queryKey: LEDGER_KEYS.draft(this.draftId() ?? ''),
		// Asked only once there is an id.
		queryFn: () => firstValueFrom(this.gateway.draft(this.draftId() as string)),
		enabled: !!this.draftId(),
	}));

	/** Q4: one form with tabs, in the order drawn. */
	readonly kinds: HandKind[] = ['receipt', 'payment', 'contra', 'journal'];
	readonly kind = signal<HandKind>('journal');
	/** Q4 Contra: money moving between your own cash and bank, written as its two lines. */
	readonly contra = signal({ from: '', to: '', amount: '', slip: '' });
	readonly date = signal(today());
	readonly reverseOn = signal('');
	readonly narration = signal('');
	readonly rows = signal<JournalRow[]>([blankRow(), blankRow()]);
	readonly posting = signal(false);
	/** One key per form: a double click or a retry never posts twice. */
	private readonly key = `jv-${crypto.randomUUID()}`;
	readonly rupees = rupees;
	/** How the date pickers show a day, in the admin's words (BN-3). */
	readonly dayShown = (day: string): string => shortDate(day);

	readonly chart = injectQuery(() => ({
		queryKey: LEDGER_KEYS.chart,
		queryFn: () => firstValueFrom(this.gateway.chart()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.locationsGateway.list()),
	}));
	readonly periods = injectQuery(() => ({
		queryKey: LEDGER_KEYS.periods,
		queryFn: () => firstValueFrom(this.gateway.periods()),
	}));
	readonly ledgers = computed(() =>
		(this.chart.data()?.ledgers ?? [])
			.filter((l) => l.handPosting && l.active)
			.sort((a, b) => a.name.localeCompare(b.name)),
	);
	/** Where a line may be booked: active, and a location the person works at. */
	readonly activeLocations = computed(() => worksAtRows(this.locations.data() ?? []));
	/** Cash and bank ledgers, the only ones a contra moves money between. */
	readonly moneyLedgers = computed(() => {
		const groups = this.chart.data()?.groups ?? [];
		const money = new Set(
			groups
				.filter((g) =>
					['cash_in_hand', 'bank_accounts'].some((key) => g.systemKey === key || g.roles.includes(key)),
				)
				.map((g) => g.id),
		);
		const parentOf = new Map(groups.map((g) => [g.id, g.parentId]));
		const under = (groupId: string): boolean => {
			for (let at: string | null | undefined = groupId; at; at = parentOf.get(at)) if (money.has(at)) return true;
			return false;
		};
		return this.ledgers().filter((l) => under(l.groupId));
	});
	/** Every ledger by id, system ledgers too (an edit's tax lines show theirs by name). */
	readonly ledgerById = computed(() => new Map((this.chart.data()?.ledgers ?? []).map((l) => [l.id, l])));
	/** B6-ED3: the places of the rows whose ledger carries a GST head (an edit's tax lines: shown, never typed). */
	readonly taxRows = computed(() => {
		const byId = this.ledgerById();
		return new Set(this.rows().flatMap((row, index) => (taxHeadOf(byId.get(row.ledgerId)) ? [index] : [])));
	});
	/** B6-ED3: the voucher being edited has tax lines, so they are worked out from its charge line. */
	readonly hasTaxLines = computed(() => {
		const byId = this.ledgerById();
		return !!this.editing.data()?.lines.some((line) => taxHeadOf(byId.get(line.ledgerId)));
	});
	/** B6-ED3: the GST rate the tax lines are worked out at, on the date typed. */
	readonly taxRate = injectQuery(() => ({
		queryKey: LEDGER_KEYS.taxRate(this.editId() ?? '', this.date()),
		// Asked only while editing a voucher with tax lines.
		queryFn: () => firstValueFrom(this.gateway.taxRate(this.editId() as string, this.date())),
		enabled: this.hasTaxLines(),
		// A new day keeps the figures shown until its rate is read (no flash of red checks); Save waits for it.
		placeholderData: keepPreviousData,
	}));
	/**
	 * B7-ED3T (owner, 22 Dec 2026): "Yes: typing the bank line's total works the charge and the tax back from it, the
	 * way Reconcile drafted it". The figure typed last, the charge line's or the bank line's total, is the one the rest
	 * follows; the charge until the total is typed.
	 */
	readonly taxFrom = signal<EditTaxFrom>('charge');
	/**
	 * B6-ED3 (owner, 22 Dec 2026): the tax lines worked out from the charge line at the rate of the date typed, by the
	 * same rule the API checks the save with; null while there are none or the rate is being read. B7-ED3T: or the
	 * charge and the tax worked back from the bank line's total, when that was typed last.
	 */
	readonly taxWork = computed<EditTaxResult | null>(() => {
		const voucher = this.editing.data();
		const rate = this.taxRate.data();
		if (!voucher || !rate || !this.hasTaxLines()) return null;
		return editTaxLines({
			previous: voucher.lines,
			lines: this.rows().map(lineOf),
			ledgers: [...this.ledgerById().values()],
			rated: rate.rated,
			ratePercent: rate.ratePercent,
			from: this.taxFrom(),
		});
	});
	readonly taxRefusal = computed(() => this.taxWork()?.refusal ?? null);
	/**
	 * The rows as shown and sent: each tax line with its worked-out figures, at its charge line's location. B7-ED3T: the
	 * figure not typed follows the one typed: the bank line's total follows the charge (the charge and its tax), or the
	 * charge line follows the total (worked back from it).
	 */
	readonly shownRows = computed<JournalRow[]>(() => {
		const plan = this.taxWork()?.plan;
		if (!plan) return this.rows();
		const across = plan.side === 'debit' ? 'credit' : 'debit';
		return this.rows().map((row, index) => {
			const worked = plan.lines.find((line) => line.index === index);
			if (worked)
				return {
					...row,
					locationId: worked.locationId,
					debit: typed(worked.debitPaise),
					credit: typed(worked.creditPaise),
				};
			if (plan.from === 'total' && index === plan.charge) return { ...row, [plan.side]: typed(plan.chargePaise) };
			if (plan.from === 'charge' && index === plan.total) return { ...row, [across]: typed(plan.totalPaise) };
			return row;
		});
	});
	readonly checks = computed(() =>
		journalChecks(
			this.shownRows(),
			this.chart.data()?.ledgers ?? [],
			this.taxWork()?.plan ? this.taxRows() : new Set(),
		),
	);
	/** The part of the books this voucher counts in, and its state that month (T1). */
	readonly part = computed<BookPart>(() => (this.kind() === 'journal' ? 'journal' : 'cash'));
	readonly periodState = computed(() => {
		const month = this.date().slice(0, 7);
		return this.periods.data()?.locks.find((l) => l.month === month && l.part === this.part())?.state ?? 'open';
	});
	/**
	 * E1: Save as the next version once the lines pass, a reason is given and this person holds the voucher; B6-ED3: and
	 * an entry with tax lines has them worked out at the rate of the date typed.
	 */
	readonly canSave = computed(
		() =>
			this.canPost() &&
			this.reason().trim().length >= 5 &&
			this.lockHeld() &&
			(!this.hasTaxLines() || (!!this.taxWork()?.plan && !this.taxRate.isPlaceholderData())),
	);
	readonly canPost = computed(() => {
		const c = this.checks();
		return (
			c.balanced &&
			c.noSystemLedger &&
			c.enoughLines &&
			c.locationsSet &&
			!c.bothSides &&
			this.periodState() !== 'locked' &&
			(this.kind() !== 'contra' || this.contra().from !== this.contra().to)
		);
	});

	constructor() {
		const start = bankLineStart(inject(ActivatedRoute).snapshot?.queryParamMap ?? convertToParamMap({}));
		if (start) {
			this.kind.set(start.kind);
			this.date.set(start.date);
			this.narration.set(start.narration);
			this.rows.set(start.rows);
		}
		effect(() => {
			const voucher = this.editing.data();
			if (!voucher) return;
			// A document's posting (a bank transfer, a depreciation run…) is edited as a journal; it keeps its kind.
			const kind = (this.kinds as string[]).includes(voucher.kind) ? (voucher.kind as HandKind) : 'journal';
			untracked(() => this.fill({ ...voucher, kind }));
		});
		effect(() => {
			const draft = this.draft.data();
			if (!draft) return;
			untracked(() => {
				this.kind.set(draft.kind);
				this.date.set(draft.date);
				this.reverseOn.set(draft.reverseOn ?? '');
				this.narration.set(draft.narration);
				this.attachments.set(draft.attachments);
				this.draftBy.set(draft.createdByName);
				this.draftUpdatedAt = draft.updatedAt;
				const rows = draft.lines.map((line) => ({
					ledgerId: line.ledgerId,
					locationId: line.locationId,
					debit: line.debitPaise ? String(line.debitPaise / 100) : '',
					credit: line.creditPaise ? String(line.creditPaise / 100) : '',
					narration: line.narration,
				}));
				while (rows.length < 2) rows.push(blankRow());
				this.rows.set(rows);
				if (draft.kind === 'contra') this.contra.set(contraOf(rows));
			});
		});
	}

	/** The form filled from a posted voucher's lines (E1 Edit). */
	private fill(voucher: {
		kind: HandKind;
		date: string;
		reverseOn: string | null;
		narration: string;
		attachments: VoucherAttachment[];
		lines: { ledgerId: string; locationId: string; debitPaise: number; creditPaise: number; narration: string }[];
	}): void {
		this.kind.set(voucher.kind);
		this.date.set(voucher.date);
		this.reverseOn.set(voucher.reverseOn ?? '');
		this.narration.set(voucher.narration);
		this.attachments.set(voucher.attachments);
		const rows = voucher.lines.map((line) => ({
			ledgerId: line.ledgerId,
			locationId: line.locationId,
			debit: typed(line.debitPaise),
			credit: typed(line.creditPaise),
			narration: line.narration,
		}));
		this.rows.set(rows);
		if (voucher.kind === 'contra') this.contra.set(contraOf(rows));
	}

	/** B6-ED3: a day picked on the date picker (one day: from and to are that day). */
	pickDate(choice: PeriodChoice): void {
		if (choice.from) this.date.set(choice.from);
	}

	pickReverseOn(choice: PeriodChoice): void {
		if (choice.from) this.reverseOn.set(choice.from);
	}

	/** Q3 Attach: files from the Media Library (bills, receipts), several allowed. */
	async attach(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'accounts_attach_files',
			accept: 'any',
			max: 20,
			already: this.attachments().length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.length)
			this.attachments.update((list) => [
				...list,
				...picked
					.filter((p) => !list.some((a) => a.assetId === p.assetId))
					.map((p) => ({ assetId: p.assetId, name: p.name })),
			]);
	}

	removeAttachment(assetId: string): void {
		this.attachments.update((list) => list.filter((a) => a.assetId !== assetId));
	}

	private draftWrite(): VoucherDraftWrite {
		return {
			kind: this.kind(),
			date: this.date(),
			narration: this.narration(),
			reverseOn: this.reverseOn() || null,
			attachments: this.attachments(),
			lines: this.rows()
				.filter((row) => row.ledgerId || row.locationId || row.debit || row.credit || row.narration)
				.map((row) => ({
					ledgerId: row.ledgerId,
					locationId: row.locationId,
					debitPaise: toPaise(row.debit),
					creditPaise: toPaise(row.credit),
					narration: row.narration,
				})),
			expectedUpdatedAt: this.draftUpdatedAt,
		};
	}

	/** Q3 Save draft: keeps what is typed, with no number; opens as `vouchers/drafts/:id` to finish later. */
	async saveDraft(): Promise<void> {
		this.savingDraft.set(true);
		try {
			const saved = await firstValueFrom(this.gateway.saveDraft(this.draftId(), this.draftWrite()));
			this.draftUpdatedAt = saved.updatedAt;
			await this.queryClient.invalidateQueries({ queryKey: LEDGER_KEYS.drafts });
			this.notifier.showSuccess(this.transloco.translate('accounts_draft_saved'));
			if (!this.draftId()) await this.router.navigate(['/accounts/vouchers/drafts', saved.id]);
		} catch (error) {
			const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
			this.notifier.showError(
				this.transloco.translate(code === 'draft_changed' ? 'accounts_draft_changed' : 'accounts_draft_failed'),
			);
		} finally {
			this.savingDraft.set(false);
		}
	}

	setKind(kind: HandKind): void {
		this.kind.set(kind);
		if (kind === 'contra') this.setContra({});
	}

	/** A contra's two lines: the money arrives in To (debit) and leaves From (credit), at the first location. */
	setContra(change: Partial<{ from: string; to: string; amount: string; slip: string }>): void {
		const next = { ...this.contra(), ...change };
		this.contra.set(next);
		const locationId = this.activeLocations()[0]?.id ?? '';
		this.rows.set([
			{
				ledgerId: next.to,
				locationId,
				debit: next.amount,
				credit: '',
				narration: next.slip ? `${SLIP}${next.slip}` : '',
			},
			{ ledgerId: next.from, locationId, debit: '', credit: next.amount, narration: '' },
		]);
	}

	setRow(index: number, change: Partial<JournalRow>): void {
		// B7-ED3T: an amount typed on the charge line or the bank line's total makes it the figure the rest follows.
		const plan = this.taxWork()?.plan;
		if (plan && ('debit' in change || 'credit' in change)) {
			if (index === plan.charge) this.taxFrom.set('charge');
			if (index === plan.total) this.taxFrom.set('total');
		}
		this.rows.update((rows) => rows.map((row, i) => (i === index ? { ...row, ...change } : row)));
	}

	addRow(): void {
		// The form always holds at least two lines; a new one starts at the last one's location.
		const last = this.rows()[this.rows().length - 1] as JournalRow;
		this.rows.update((rows) => [...rows, blankRow(last.locationId)]);
	}

	removeRow(index: number): void {
		if (this.rows().length > 2) this.rows.update((rows) => rows.filter((_, i) => i !== index));
	}

	/** The voucher as written: its filled lines only. */
	private written(): Omit<JournalVoucherWrite, 'draftId'> {
		return {
			kind: this.kind(),
			date: this.date(),
			narration: this.narration(),
			reverseOn: this.reverseOn() || null,
			attachments: this.attachments(),
			idempotencyKey: this.key,
			lines: this.shownRows()
				.filter((row) => row.ledgerId && (toPaise(row.debit) || toPaise(row.credit)))
				.map((row) => ({
					ledgerId: row.ledgerId,
					locationId: row.locationId,
					debitPaise: toPaise(row.debit),
					creditPaise: toPaise(row.credit),
					narration: row.narration,
				})),
		};
	}

	/** E1 Save: the next version under the same number, with the reason; opens it. */
	async save(): Promise<void> {
		const current = this.editing.data();
		if (!this.canSave() || !current) return;
		this.posting.set(true);
		try {
			const voucher = await firstValueFrom(
				this.gateway.edit(current.id, {
					...this.written(),
					reason: this.reason().trim(),
					expectedVersion: current.version,
				}),
			);
			await this.queryClient.invalidateQueries({ queryKey: ['accounts'] });
			this.notifier.showSuccess(
				this.transloco.translate('accounts_voucher_edited', {
					number: voucher.number,
					version: voucher.version,
				}),
			);
			await this.router.navigate(['/accounts/vouchers', voucher.id]);
		} catch (error) {
			const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
			const known: Record<string, string> = {
				voucher_changed: 'accounts_voucher_changed',
				cash_sheet_closed: 'accounts_cash_sheet_closed',
				voucher_posted_by_document: 'accounts_refused_posted_by_document',
				voucher_not_editable: 'accounts_voucher_not_editable',
				location_out_of_scope: 'accounts_location_out_of_scope',
			};
			this.notifier.showError(
				cashShortWords(error, (key, values) => this.transloco.translate(key, values)) ??
					this.transloco.translate(
						known[code] ??
							(code.startsWith('voucher_problem:')
								? `accounts_problem_${code.split(':')[1]}`
								: 'accounts_post_failed'),
					),
			);
		} finally {
			this.posting.set(false);
		}
	}

	async post(): Promise<void> {
		if (!this.canPost()) return;
		this.posting.set(true);
		try {
			const voucher = await firstValueFrom(this.gateway.post({ ...this.written(), draftId: this.draftId() }));
			await this.queryClient.invalidateQueries({ queryKey: ['accounts'] });
			this.notifier.showSuccess(this.transloco.translate('accounts_voucher_posted', { number: voucher.number }));
			await this.router.navigate(['/accounts/vouchers', voucher.id]);
		} catch (error) {
			const code = (error as { error?: { error?: { message?: string } } }).error?.error?.message ?? '';
			// B-21: a draft someone else posted first is named by the number it became.
			const draftGone: Record<string, string> = {
				draft_already_posted: 'accounts_draft_already_posted',
				draft_not_found: 'accounts_draft_not_found',
			};
			this.notifier.showError(
				cashShortWords(error, (key, values) => this.transloco.translate(key, values)) ??
					this.transloco.translate(
						draftGone[code] ??
							(code.startsWith('voucher_problem:')
								? `accounts_problem_${code.split(':')[1]}`
								: 'accounts_post_failed'),
						apiIssueParams(error),
					),
			);
		} finally {
			this.posting.set(false);
		}
	}
}
