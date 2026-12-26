import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { adjustmentNeedsApproval } from '@saha-textile/core-domain/purchasing';
import { Subject, catchError, debounceTime, firstValueFrom, of, switchMap } from 'rxjs';

import { issueRefusal, purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { RupeesPipe, StockQuantityPipe, requestKey } from '@core/purchasing/purchasing-format';
import { StockGateway } from '@core/purchasing/stock.gateway';
import { AuthStore } from '@core/state/auth.store';
import { FmPicker, type FmPicked } from '@features/media/file-manager/fm-picker';
import { parseQuantity } from '@features/purchasing/shared/variant-grid';
import { NumberDirective } from '@shared/directives/numbers-only.directive';

import type {
	AdjustmentOutcome,
	AdjustmentPreview,
	AdjustmentResult,
	HoldReason,
	InventoryReasonCode,
	StockAdjustmentWrite,
	StockListRow,
	StockPlace,
} from '@saha-textile/contracts';

export type AdjustAction = StockAdjustmentWrite['action'];

/** Reasons Adjust offers per action (the fixed list; photoshoot and display are holds now). */
export const ADJUST_REASONS: Readonly<Record<'remove' | 'add', readonly InventoryReasonCode[]>> = {
	remove: [
		'damage',
		'lost_missing',
		'manual_recount_correction',
		'supplier_shortage',
		'internal_use_sample',
		'other',
	],
	add: ['manual_recount_correction', 'system_migration_correction', 'other'],
};
/** E1 "What happens to it" for removed pieces (accounts brief D5). */
export const ADJUST_OUTCOMES: readonly AdjustmentOutcome[] = ['writtenOff', 'keptDamaged'];
export const HOLD_REASONS: readonly HoldReason[] = [
	'waiting_for_supplier',
	'photoshoot',
	'store_display',
	'quality_check',
	'exhibition',
	'with_a_tailor',
];

/** What a write-off or addition needs before it can be sent (P12: every write-off has a note). */
export function adjustProblem(input: {
	action: AdjustAction;
	units: number | null;
	reason: InventoryReasonCode | null;
	holdReason: HoldReason | null;
	holdId: string | null;
	note: string;
}): string | null {
	if (!input.units || input.units <= 0) return 'qty_required';
	if ((input.action === 'remove' || input.action === 'add') && !input.reason) return 'adjust_pick_reason';
	if (input.action === 'hold' && !input.holdReason) return 'adjust_pick_hold_reason';
	if (input.action === 'release' && !input.holdId) return 'adjust_pick_hold';
	if ((input.action === 'remove' || input.reason === 'other') && input.note.trim().length < 3)
		return 'adjust_note_required';
	return null;
}

/**
 * Adjust stock (i04, i04b): take out, add, move to held, release from held. Write-offs and
 * additions by someone without Approve write-offs become a request and stock waits (P2); with it
 * they apply at once, recorded as approved by them. Holds and releases never wait.
 */
@Component({
	selector: 'app-adjust-popup',
	templateUrl: './adjust-popup.html',
	imports: [NumberDirective, FormsModule, RupeesPipe, StockQuantityPipe, TranslocoModule],
})
export class AdjustPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly modals = inject(NgbModal);
	private readonly gateway = inject(StockGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);
	private readonly destroyRef = inject(DestroyRef);

	readonly row = signal<StockListRow | null>(null);
	/** The row as the screen handed it in (on All locations, the company's figures). */
	private base: StockListRow | null = null;
	/**
	 * Where the change happens (brief "Locations, refunds and money from abroad" §2, 2026-12-07): the location chosen on
	 * All Stock, or the one picked here. Since Users and Roles round 3 the server takes a stock change only with its
	 * location (`location_needed`) and never falls back on the header pill; null is sent only with a hold, whose own
	 * location it is.
	 */
	readonly where = signal<string | null>(null);
	/** §2: on All locations the popup asks first, among the reader's own locations. */
	readonly choices = signal<StockPlace[]>([]);
	/** The reader works at no location that holds stock, so there is nowhere for them to change it. */
	readonly noPlace = signal(false);
	readonly action = signal<AdjustAction>('remove');
	readonly quantity = signal('');
	readonly reason = signal<InventoryReasonCode | null>('damage');
	readonly holdReason = signal<HoldReason | null>('waiting_for_supplier');
	readonly holdId = signal<string | null>(null);
	readonly holds = signal<Array<{ id: string; quantity: number; reason: HoldReason; note: string; since: string }>>(
		[],
	);
	/** The holds could not be read, so nobody knows whether any are there. */
	readonly holdsUnread = signal(false);
	readonly note = signal('');
	readonly photos = signal<FmPicked[]>([]);
	readonly preview = signal<AdjustmentPreview | null>(null);
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);
	readonly holdReasons = HOLD_REASONS;
	readonly outcomes = ADJUST_OUTCOMES;
	/** E1: removed pieces are written off (input tax reversed) or kept, held as damaged (a hold, never waits). */
	readonly outcome = signal<AdjustmentOutcome>('writtenOff');
	private readonly key = requestKey('adjust');
	private readonly changes = new Subject<StockAdjustmentWrite | null>();

	readonly canApprove = computed(() => this.auth.permissions().includes('stock.approve'));
	readonly actions = computed<AdjustAction[]>(() => {
		const has = (code: string) => this.auth.permissions().includes(code);
		const writes = has('stock.adjust') || has('stock.approve');
		return [
			...(writes ? (['remove', 'add'] as const) : []),
			...(has('stock.hold') ? (['hold', 'release'] as const) : []),
		];
	});
	readonly reasons = computed(() => {
		const action = this.action();
		return action === 'remove' || action === 'add' ? ADJUST_REASONS[action] : [];
	});
	readonly units = computed(() => {
		const row = this.row();
		if (!row) return null;
		const parsed = parseQuantity(this.quantity(), row.soldBy);
		return parsed && 'units' in parsed ? parsed.units : null;
	});
	/** What the server will do: pieces kept as damaged are a hold. */
	readonly effectiveAction = computed<AdjustAction>(() =>
		this.action() === 'remove' && this.outcome() === 'keptDamaged' && !this.holdId() ? 'hold' : this.action(),
	);
	readonly needsApproval = computed(() => adjustmentNeedsApproval(this.effectiveAction(), this.canApprove()));
	readonly problem = computed(() =>
		!this.where() && !this.holdId()
			? 'adjust_pick_location'
			: adjustProblem({
					action: this.action(),
					units: this.units(),
					reason: this.reason(),
					holdReason: this.holdReason(),
					holdId: this.holdId(),
					note: this.note(),
				}),
	);

	constructor() {
		this.changes
			.pipe(
				debounceTime(300),
				switchMap((body) => (body ? this.gateway.preview(body).pipe(catchError(() => of(null))) : of(null))),
				takeUntilDestroyed(this.destroyRef),
			)
			.subscribe((preview) => this.preview.set(preview));
	}

	/**
	 * Opens on one item. §2: `locationId` is where it happens (All Stock on one location, the row's figures are that
	 * location's); `ask` lists the reader's locations to pick from first (All Stock on All locations; with one, it is
	 * filled in). A screen that names neither, nor a hold (an item's page, a report's row, the product form), is asked
	 * here among the locations the reader works at, read without Settings rights.
	 */
	async start(
		row: StockListRow,
		preset: { action?: AdjustAction; holdId?: string; locationId?: string; ask?: readonly StockPlace[] } = {},
	): Promise<void> {
		this.row.set(row);
		this.base = row;
		this.where.set(preset.locationId ?? null);
		const named = !!preset.locationId || !!preset.holdId;
		// Locations that could not be read (the shared toast says so) are not "none": nothing is said about the reader.
		const read = preset.ask ?? (named ? [] : await firstValueFrom(this.gateway.places()).catch(() => null));
		const ask = preset.ask ?? (read ?? []).filter((place) => place.inReach);
		this.choices.set([...ask]);
		this.noPlace.set(!named && read !== null && ask.length === 0);
		const first = this.actions()[0];
		this.setAction(preset.action ?? first ?? 'remove');
		if (preset.holdId) this.holdId.set(preset.holdId);
		const only = ask.length === 1 ? ask[0] : undefined;
		if (only) await this.located(only.id);
		await this.loadHolds();
		if (preset.holdId) {
			const hold = this.holds().find((item) => item.id === preset.holdId);
			if (hold)
				this.quantity.set(row.soldBy === 'metre' ? (hold.quantity / 10).toFixed(1) : String(hold.quantity));
		}
		this.changed();
	}

	/** The holds on the item where the change happens (§2), or all of them when that is left to the server. */
	private async loadHolds(): Promise<void> {
		const row = this.row() as StockListRow;
		try {
			this.holds.set(await firstValueFrom(this.gateway.holdsOf(row.variantId, this.where())));
			this.holdsUnread.set(false);
		} catch {
			this.holds.set([]);
			this.holdsUnread.set(true);
		}
	}

	/**
	 * §2: the item as the location picked holds it (nothing there reads as nought). Figures that could not be read (the
	 * shared toast says so) are not nought: the location is asked for again.
	 */
	private async located(id: string | null): Promise<void> {
		const base = this.base as StockListRow;
		this.where.set(id);
		if (!id) {
			this.row.set(base);
			return;
		}
		const page = await firstValueFrom(
			this.gateway.list({ locationId: id, q: base.sku, page: 1, pageSize: 100 }),
		).catch(() => null);
		// Another location was picked meanwhile: this answer is not for it.
		if (this.where() !== id) return;
		if (!page) {
			this.where.set(null);
			this.row.set(base);
			return;
		}
		const here = page.items.find((item) => item.variantId === base.variantId);
		this.row.set(here ?? { ...base, onHand: 0, held: 0, inOrders: 0, freeToSell: 0 });
	}

	/** §2: on All locations, the location picked first; its holds and figures follow. */
	async setWhere(id: string | null): Promise<void> {
		this.holdId.set(null);
		await this.located(id);
		await this.loadHolds();
		this.changed();
	}

	setAction(action: AdjustAction): void {
		this.action.set(action);
		const list = action === 'remove' || action === 'add' ? ADJUST_REASONS[action] : [];
		if (!list.includes(this.reason() ?? ('' as InventoryReasonCode))) this.reason.set(list[0] ?? null);
		if (action !== 'release' && action !== 'remove') this.holdId.set(null);
		this.changed();
	}

	body(): StockAdjustmentWrite | null {
		const row = this.row();
		const units = this.units();
		if (!row || !units) return null;
		const action = this.action();
		return {
			variantId: row.variantId,
			action,
			quantity: units,
			reasonCode: action === 'remove' || action === 'add' ? this.reason() : null,
			holdReason: action === 'hold' ? this.holdReason() : null,
			holdId: action === 'release' || action === 'remove' ? this.holdId() : null,
			// Pieces already held are written off; only free pieces can be kept as damaged.
			...(action === 'remove' ? { outcome: this.holdId() ? 'writtenOff' : this.outcome() } : {}),
			note: this.note().trim(),
			photoAssetIds: this.photos().map((photo) => photo.assetId),
			requestKey: this.key,
			// Where it happens (§2): the location chosen; null only with a hold, whose own location the API takes.
			locationId: this.where(),
		};
	}

	changed(): void {
		this.error.set(null);
		this.changes.next(this.problem() === 'adjust_note_required' || !this.problem() ? this.body() : null);
	}

	/** Why the change can't go ahead, in words: the code and figures the preview gives beside the API's sentence. */
	whyNot(plan: AdjustmentPreview): string {
		return issueRefusal(
			{ code: 'refused', message: String(plan.refusal), target: null, ...plan.refusalIssue },
			this.transloco,
		);
	}

	setOutcome(outcome: AdjustmentOutcome): void {
		this.outcome.set(outcome);
		this.changed();
	}

	async addPhotos(): Promise<void> {
		const popup = this.modals.open(FmPicker, {
			size: 'xl',
			windowClass: 'theme-modal media-modal fm-picker',
			scrollable: true,
		});
		(popup.componentInstance as FmPicker).start({
			title: 'adjust_photos_pick',
			accept: 'image',
			max: 6,
			already: this.photos().length,
			profile: null,
		});
		const picked = (await popup.result.catch(() => null)) as FmPicked[] | null;
		if (picked?.length) this.photos.update((list) => [...list, ...picked].slice(0, 6));
	}

	/** The button says what happens (i04b): "Ask for approval", "Write off 2 now", "Move 1 to held"… */
	buttonKey(): string {
		const action = this.effectiveAction();
		if ((action === 'remove' || action === 'add') && this.needsApproval()) return 'ask_for_approval';
		return `adjust_do_${action}`;
	}

	async save(): Promise<void> {
		const body = this.body();
		if (!body || this.problem() || this.busy() || this.preview()?.refusal) return;
		this.busy.set(true);
		this.error.set(null);
		try {
			const result: AdjustmentResult = await firstValueFrom(this.gateway.adjust(body));
			this.modal.close(result);
		} catch (error) {
			this.error.set(purchaseRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}
