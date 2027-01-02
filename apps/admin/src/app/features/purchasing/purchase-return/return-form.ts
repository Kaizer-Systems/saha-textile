import { Component, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { computeReturnTotals, keptOutAtCheck } from '@saha-textile/core-domain/purchasing';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, type Select2Data, type Select2SearchEvent, type Select2UpdateEvent } from 'ng-select2-component';
import { defer, firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { RupeesPipe, StockQuantityPipe, apiStatus, shortDate } from '@core/purchasing/purchasing-format';
import { PURCHASING_KEYS, PurchasingGateway } from '@core/purchasing/purchasing.gateway';
import { OpenedRecord } from '@core/state/opened-record';
import { NotificationService } from '@data-access/services/notification.service';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { RecordMissing } from '@shared/ui/record-missing/record-missing';

import { CapPopup } from './cap-popup';
import { ReturnSend } from './return-send';
import { injectPurchasePlaces } from '../shared/purchase-places';
import { parseQuantity } from '../shared/variant-grid';

import type {
	PurchaseEntry,
	PurchaseEntryListRow,
	PurchaseReturn,
	PurchaseReturnReason,
	ReturnableLine,
} from '@saha-textile/contracts';

export const RETURN_REASONS: readonly PurchaseReturnReason[] = [
	'damaged_on_arrival',
	'wrong_item',
	'short_supplied',
	'quality_after_accepting',
	'extra_sent',
	'other',
];

/** Short supplied claims for goods that never came: no goods travel, only a debit note (r01). */
export const kindFor = (reason: PurchaseReturnReason) =>
	reason === 'short_supplied' ? 'short_supply' : 'return_goods';

export interface ReturnRow {
	line: ReturnableLine;
	quantity: string;
}

/** Whole stock units typed on a row (pieces, or tenths of a metre), 0 when empty or unreadable. */
export function unitsOf(row: ReturnRow): number {
	const parsed = parseQuantity(row.quantity, row.line.soldBy);
	return parsed && 'units' in parsed ? parsed.units : 0;
}

/**
 * A new purchase return (r02): always from a posted purchase entry, so the cost that comes off is
 * that entry's own. Quantities are capped by received less already returned, and by what is free
 * (not held, not in paid orders); asking for more opens r03 with the reason and the smaller number.
 */
@Component({
	selector: 'app-return-form',
	templateUrl: './return-form.html',
	imports: [
		NumberDirective,
		FormFields,
		FormsModule,
		PageWrapper,
		ReadFailed,
		RecordMissing,
		RouterModule,
		RupeesPipe,
		Select2,
		StockQuantityPipe,
		TranslocoModule,
	],
})
export class ReturnForm {
	private readonly route = inject(ActivatedRoute);
	private readonly router = inject(Router);
	private readonly gateway = inject(PurchasingGateway);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);

	/** The draft in the address: until it is read with its entry, a save would make a second draft beside it. */
	readonly id = this.route.snapshot.paramMap.get('id');
	readonly opened = new OpenedRecord();
	readonly existing = signal<PurchaseReturn | null>(null);
	/** A draft the goods check made: its pieces and its location stay; only the reason, the note and photos change. */
	readonly checked = computed(() => {
		const doc = this.existing();
		return !!doc && keptOutAtCheck(doc);
	});
	/** The reasons to choose from: pieces that arrived are never short supplied, and pieces that never came only that. */
	readonly reasons = computed(() =>
		this.checked() ? RETURN_REASONS.filter((reason) => kindFor(reason) === this.existing()?.kind) : RETURN_REASONS,
	);
	readonly entry = signal<PurchaseEntry | null>(null);
	/** The entry's returns so far: what they took is off the bill before this one is worked out. */
	private readonly returned = signal<readonly PurchaseReturn[]>([]);
	readonly holdId = signal<string | null>(this.route.snapshot.queryParamMap.get('hold'));
	/** Where the held pieces are, from Held pieces: they can only leave from there. */
	private readonly heldAt = this.route.snapshot.queryParamMap.get('location');
	readonly reason = signal<PurchaseReturnReason>('quality_after_accepting');
	readonly note = signal('');
	readonly photos = signal<Array<{ assetId: string; name: string }>>([]);
	readonly rows = signal<ReturnRow[]>([]);
	/** §1 Sent from: taken from the entry's Received at; the pieces must be there. */
	readonly locationId = signal('');
	readonly places = injectPurchasePlaces();
	readonly saving = signal(false);
	readonly conflict = signal<string | null>(null);

	/* the posted entry picker, when the return did not start from an entry */
	readonly entrySearch = signal('');
	readonly entryOptions = signal<PurchaseEntryListRow[]>([]);
	/** The entries could not be read: the list says so, never "nothing found". */
	readonly entriesUnread = signal(false);
	readonly entrySelect = computed<Select2Data>(() =>
		this.entryOptions().map((row) => ({
			value: row.id,
			label: `${row.number ?? ''} · ${row.supplierName} · ${shortDate(row.billDate)}`,
		})),
	);

	readonly kind = computed(() => kindFor(this.reason()));
	/** The return as the API works it out from the bill: null until its entry is read. */
	readonly totals = computed(() => {
		const entry = this.entry();
		if (!entry) return null;
		const picks = this.rows().map((row) => ({ entryLineId: row.line.entryLineId, quantity: unitsOf(row) }));
		return computeReturnTotals(entry, picks, this.returned(), this.existing()?.id ?? null);
	});
	readonly picked = computed(() =>
		this.rows()
			.map((row) => ({ row, units: unitsOf(row) }))
			.filter((item) => item.units > 0),
	);
	readonly problems = computed(() =>
		this.rows().map((row) => {
			if (!row.quantity.trim()) return null;
			const parsed = parseQuantity(row.quantity, row.line.soldBy);
			if (!parsed) return null;
			if ('problem' in parsed) return parsed.problem;
			return parsed.units > row.line.freeToReturn ? 'pr_more_than_free' : null;
		}),
	);
	/** Audit F-10: the goods check's own return drafts for the picked lines, while this one says Damaged on arrival. */
	readonly checkDrafts = computed(() => {
		if (this.checked() || this.reason() !== 'damaged_on_arrival') return [];
		const ids = this.picked().flatMap(({ row }) => row.line.keptOutAtCheck?.draftReturnId ?? []);
		return [...new Set(ids)];
	});
	/** The drafts the person ticked as seen: another draft asks again. */
	readonly seenDrafts = signal<readonly string[]>([]);
	readonly draftsSeen = computed(() => this.checkDrafts().every((id) => this.seenDrafts().includes(id)));
	readonly canSave = computed(
		() =>
			!this.saving() &&
			!this.opened.waiting() &&
			this.draftsSeen() &&
			!!this.entry() &&
			!!this.locationId() &&
			this.picked().length > 0 &&
			this.problems().every((problem) => !problem),
	);

	constructor() {
		// Before an entry is picked, Sent from shows the header's location, else the default stock location, else the
		// reader's first; picking the entry takes its Received at.
		effect(() => {
			if (this.locationId() || this.entry()) return;
			const id = this.places.pick(this.places.current(), this.places.home());
			if (id) this.locationId.set(id);
		});
		const reason = this.route.snapshot.queryParamMap.get('reason') as PurchaseReturnReason | null;
		if (reason && RETURN_REASONS.includes(reason)) this.reason.set(reason);
		this.load();
	}

	/** What the address names: a draft, with its entry and what can still go back, or the entry of a new return. */
	load(): void {
		const id = this.id;
		const entryId = this.route.snapshot.queryParamMap.get('entry');
		if (id) this.opened.read(defer(() => this.readDraft(id))).subscribe();
		else if (entryId) void this.useEntry(entryId);
		// From held stock (i06): look for the entry the pieces came on by their SKU.
		else
			void this.searchEntries({
				search: this.route.snapshot.queryParamMap.get('sku') ?? '',
			} as Select2SearchEvent);
	}

	private async readDraft(id: string): Promise<PurchaseReturn> {
		const doc = await firstValueFrom(this.gateway.returnDoc(id));
		if (doc.status !== 'draft') {
			void this.router.navigate(['/purchase-returns', id], { replaceUrl: true });
			return doc;
		}
		this.existing.set(doc);
		this.reason.set(doc.reason);
		this.note.set(doc.noteToSupplier ?? '');
		this.photos.set(doc.photoAssetIds.map((assetId) => ({ assetId, name: assetId })));
		this.holdId.set(doc.holdId);
		await this.readEntry(doc.purchaseEntryId, doc);
		return doc;
	}

	async searchEntries(event: Select2SearchEvent): Promise<void> {
		const q = (event.search ?? '').trim();
		try {
			const page = await firstValueFrom(
				this.gateway.entries({ filter: 'all', page: 1, pageSize: 30, ...(q ? { q } : {}) }),
			);
			this.entryOptions.set(page.items.filter((row) => row.status === 'posted'));
			this.entriesUnread.set(false);
		} catch {
			this.entryOptions.set([]);
			this.entriesUnread.set(true);
		}
	}

	chooseEntry(event: Select2UpdateEvent): void {
		const value = typeof event.value === 'string' ? event.value : '';
		if (value && value !== this.entry()?.id) void this.useEntry(value);
	}

	/** The entry of the return, or the same one read again for another location or reason. */
	async useEntry(entryId: string, doc: PurchaseReturn | null = null): Promise<void> {
		try {
			await this.readEntry(entryId, doc);
		} catch (error) {
			this.notifier.showError(purchaseRefusal(error, this.transloco));
		}
	}

	/**
	 * Loads the entry and what each of its lines can still give back from Sent from: the draft's, else where the pieces
	 * are held, else the entry's Received at (else the reader's first location).
	 */
	private async readEntry(entryId: string, doc: PurchaseReturn | null): Promise<void> {
		const entry = await firstValueFrom(this.gateway.entry(entryId));
		const kept = this.entry()?.id === entryId ? this.locationId() : '';
		const from = kept || doc?.locationId || this.heldAt || entry.locationId || '';
		const locationId = this.places.pick(from) || from;
		const [lines, returned] = await Promise.all([
			firstValueFrom(
				this.gateway.returnable(entryId, this.kind(), this.holdId(), doc?.id ?? null, locationId || null),
			),
			firstValueFrom(this.gateway.returnsForEntry(entryId)),
		]);
		this.returned.set(returned);
		this.entry.set(entry);
		this.locationId.set(locationId);
		const typed = new Map((doc?.lines ?? []).map((line) => [line.entryLineId, line.quantity]));
		// The check's own lines were never in stock: what stock has free says nothing about them.
		const shown =
			doc && keptOutAtCheck(doc)
				? lines.flatMap((line) => {
						const units = typed.get(line.entryLineId);
						return units === undefined ? [] : [{ ...line, freeToReturn: units }];
					})
				: lines;
		this.rows.set(
			shown.map((line) => {
				const units = typed.get(line.entryLineId) ?? (this.holdId() ? line.freeToReturn : 0);
				return {
					line,
					quantity: units ? (line.soldBy === 'metre' ? (units / 10).toFixed(1) : String(units)) : '',
				};
			}),
		);
	}

	/** Another Sent from: what can go back is read again for that location. */
	async setLocation(locationId: string): Promise<void> {
		this.locationId.set(locationId);
		const entry = this.entry();
		if (entry) await this.useEntry(entry.id, this.existing());
	}

	/** A short claim and a goods return take from different amounts: re-read them on a change of reason. */
	async setReason(reason: PurchaseReturnReason): Promise<void> {
		const before = this.kind();
		this.reason.set(reason);
		const entry = this.entry();
		if (entry && kindFor(reason) !== before) await this.useEntry(entry.id, this.existing());
	}

	setQuantity(index: number, value: string): void {
		this.rows.update((rows) => rows.map((row, i) => (i === index ? { ...row, quantity: value } : row)));
	}

	/** More than is free (r03): say why, and offer the smaller number. */
	async checkCap(index: number): Promise<void> {
		const row = this.rows()[index];
		if (!row || unitsOf(row) <= row.line.freeToReturn) return;
		const popup = this.modals.open(CapPopup, {
			centered: true,
			windowClass: 'theme-modal text-center',
			ariaLabelledBy: 'cap_popup_title',
		});
		(popup.componentInstance as CapPopup).start(row.line);
		const take = await popup.result.catch(() => null);
		const free = row.line.freeToReturn;
		if (take === 'take')
			this.setQuantity(index, row.line.soldBy === 'metre' ? (free / 10).toFixed(1) : String(free));
	}

	async addPhotos(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'return_photos_pick',
			accept: 'image',
			max: 10,
			already: this.photos().length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.length)
			this.photos.update((list) =>
				[...list, ...picked.map((p) => ({ assetId: p.assetId, name: p.name }))].slice(0, 10),
			);
	}

	async save(quietly = false): Promise<PurchaseReturn | null> {
		const entry = this.entry();
		if (!entry || !this.canSave()) return null;
		this.saving.set(true);
		this.conflict.set(null);
		const existing = this.existing();
		try {
			const saved = await firstValueFrom(
				this.gateway.saveReturn(existing?.id ?? null, {
					purchaseEntryId: entry.id,
					locationId: this.locationId(),
					kind: this.kind(),
					reason: this.reason(),
					noteToSupplier: this.note().trim() || null,
					photoAssetIds: this.photos().map((photo) => photo.assetId),
					lines: this.picked().map((item) => ({
						entryLineId: item.row.line.entryLineId,
						quantity: item.units,
					})),
					holdId: this.holdId(),
					acceptedCheckReturnIds: this.checkDrafts(),
					...(existing ? { version: existing.version } : {}),
				}),
			);
			this.existing.set(saved);
			void this.queryClient.invalidateQueries({ queryKey: PURCHASING_KEYS.returns });
			if (!quietly) {
				this.notifier.showSuccess(this.transloco.translate('pr_draft_saved'));
				void this.router.navigate(['/purchase-returns', saved.id]);
			}
			return saved;
		} catch (error) {
			const message = purchaseRefusal(error, this.transloco);
			if (apiStatus(error) === 409) this.conflict.set(message);
			else this.notifier.showError(message);
			return null;
		} finally {
			this.saving.set(false);
		}
	}

	/** Send to supplier: saved first; sending gives the debit note its number and takes the stock out. */
	async send(): Promise<void> {
		const saved = await this.save(true);
		if (!saved) return;
		const popup = this.modals.open(ReturnSend, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'return_send_title',
		});
		(popup.componentInstance as ReturnSend).start(saved);
		const sent = (await popup.result.catch(() => null)) as PurchaseReturn | null;
		void this.router.navigate(['/purchase-returns', saved.id]);
		if (sent) this.notifier.showSuccess(this.transloco.translate('pr_sent', { number: sent.number ?? '' }));
	}
}
