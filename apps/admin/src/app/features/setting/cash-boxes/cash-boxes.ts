import { Component, computed, effect, inject, signal, untracked, type TemplateRef } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';
import { injectQuery, QueryClient } from '@tanstack/angular-query-experimental';
import { Select2, Select2OptionDirective } from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { cashProblem } from '@core/cash/cash-refusal';
import { CASH_KEYS, CashGateway } from '@core/cash/cash.gateway';
import { LOCATION_KEYS, LocationsGateway } from '@core/locations/locations.gateway';
import { AuthStore } from '@core/state/auth.store';
import { NotificationService } from '@data-access/services/notification.service';
import { rupees } from '@features/accounts/ledger-helpers';
import { paiseOf } from '@features/cash/cash-format';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { ReadFailed } from '@shared/ui/read-failed/read-failed';
import { MadeFrom } from '@shared/util/made-from';

import type { CashBoxWrite, CashRules, CashSettingsView, Denomination } from '@saha-textile/contracts';

type BoxRow = CashBoxWrite & { key: string };

/** A new box's starting values. */
const blankBox = (): BoxRow => ({
	key: `new_${Math.random().toString(36).slice(2)}`,
	name: '',
	locationId: '',
	kind: 'day_sheet',
	floatPaise: 0,
	countedBy: 'cashier',
	reviewedBy: 'location_manager',
	active: true,
});

/** Everything the page holds and saves. */
interface CashPage {
	boxes: BoxRow[];
	denominations: Denomination[];
	bill: string;
	days: number;
	autoAccept: string;
}

const pageOf = ({ boxes, settings: { denominations, rules } }: CashSettingsView): CashPage => ({
	boxes: boxes.map(({ id, name, locationId, kind, floatPaise, countedBy, reviewedBy, active }) => ({
		...{ key: id, name, locationId, kind, floatPaise, countedBy, reviewedBy, active },
	})),
	denominations: denominations.map((d) => ({ ...d })),
	bill: String(rules.billPhotoOverPaise / 100),
	days: rules.suspenseDays,
	autoAccept: String(rules.autoAcceptUpToPaise / 100),
});

/** The settings as the copy a save names: the one row of its kind, whose `updatedAt` every save moves. */
const copyOf = ({ settings: { updatedAt } }: CashSettingsView) => ({ id: 'cash', updatedAt });

/**
 * Settings › Cash boxes (accounts brief O1): each location's boxes with their float, who counts and who reviews; the
 * notes and coins counted at day end (what is in circulation on, the rest off); and the rules for bills, suspense and
 * small differences. Saved together.
 */
@Component({
	selector: 'app-cash-boxes-settings',
	imports: [PageWrapper, TranslocoModule, FormsModule, ReadFailed, Select2, Select2OptionDirective],
	templateUrl: './cash-boxes.html',
})
export class CashBoxesSettings {
	private readonly gateway = inject(CashGateway);
	private readonly places = inject(LocationsGateway);
	private readonly modals = inject(NgbModal);
	private readonly queryClient = inject(QueryClient);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly auth = inject(AuthStore);

	readonly inr = (paise: number) => rupees(paise);
	readonly canEdit = computed(() => this.auth.permissions().includes('cash.settings'));
	readonly boxes = signal<BoxRow[]>([]);
	readonly denominations = signal<Denomination[]>([]);
	readonly bill = signal('');
	readonly days = signal(30);
	readonly autoAccept = signal('0');
	readonly editing = signal<BoxRow>(blankBox());
	readonly float = signal('');
	readonly busy = signal(false);
	private modal: NgbModalRef | null = null;
	/** The box as the pop-up was opened with it. */
	private opened = this.editing();
	private readonly madeFrom = new MadeFrom<CashPage>();

	readonly settings = injectQuery(() => ({
		queryKey: CASH_KEYS.settings,
		queryFn: () => firstValueFrom(this.gateway.settings()),
	}));
	readonly locations = injectQuery(() => ({
		queryKey: LOCATION_KEYS.list,
		queryFn: () => firstValueFrom(this.places.list()),
	}));
	readonly placeName = (id: string) => (this.locations.data() ?? []).find((l) => l.id === id)?.name ?? '—';

	constructor() {
		effect(() => {
			const view = this.settings.data();
			if (!view) return;
			untracked(() => {
				const page = pageOf(view);
				if (!this.madeFrom.fillsWith(copyOf(view), page, this.shown())) return;
				this.boxes.set(page.boxes);
				this.denominations.set(page.denominations);
				this.bill.set(page.bill);
				this.days.set(page.days);
				this.autoAccept.set(page.autoAccept);
			});
		});
	}

	private shown(): CashPage {
		return {
			boxes: this.boxes(),
			denominations: this.denominations(),
			bill: this.bill(),
			days: this.days(),
			autoAccept: this.autoAccept(),
		};
	}

	toggle(index: number, on: boolean): void {
		this.denominations.update((list) => list.map((d, at) => (at === index ? { ...d, on } : d)));
	}

	editBox(template: TemplateRef<unknown>, row: BoxRow | null): void {
		const start = row ? { ...row } : { ...blankBox(), locationId: this.locations.data()?.[0]?.id ?? '' };
		this.opened = start;
		this.editing.set(start);
		this.float.set(String(start.floatPaise / 100));
		this.modal = this.modals.open(template, { centered: true });
	}

	setEditing(change: Partial<BoxRow>): void {
		this.editing.update((row) => ({ ...row, ...change }));
	}

	/**
	 * The pop-up's Done: the box joins the list, saved with the page. Of a box already there only what was changed in the
	 * pop-up goes in: the page may have been read again under it, with what somebody else saved of that box.
	 */
	keepBox(): void {
		const row = { ...this.editing(), floatPaise: paiseOf(this.float()) ?? 0 };
		if (!row.name.trim() || !row.locationId) return;
		const opened = this.opened;
		const changed = Object.fromEntries(
			Object.entries(row).filter(([field, value]) => value !== opened[field as keyof BoxRow]),
		);
		this.boxes.update((list) =>
			list.some((b) => b.key === row.key)
				? list.map((b) => (b.key === row.key ? { ...b, ...changed } : b))
				: [...list, row],
		);
		this.modal?.close();
	}

	private rules(): CashRules {
		return {
			billPhotoOverPaise: Math.round(Number(this.bill() || 0) * 100),
			suspenseDays: Number(this.days()) || 1,
			autoAcceptUpToPaise: Math.round(Number(this.autoAccept() || 0) * 100),
		};
	}

	async save(): Promise<void> {
		this.busy.set(true);
		const sent = this.shown();
		try {
			const saved = await firstValueFrom(
				this.gateway.saveSettings({
					expectedUpdatedAt: this.madeFrom.expectedUpdatedAt,
					boxes: this.boxes().map(({ key, ...box }) => ({
						...box,
						...(key.startsWith('new_') ? {} : { id: key }),
					})),
					denominations: this.denominations(),
					rules: this.rules(),
				}),
			);
			this.madeFrom.saved(copyOf(saved), sent);
			this.notifier.showSuccess(this.transloco.translate('cash_settings_saved'));
			await this.queryClient.invalidateQueries({ queryKey: CASH_KEYS.all });
		} catch (error) {
			const problem = cashProblem(error, this.transloco);
			this.notifier.showError(this.transloco.translate(problem.key, problem.params));
		} finally {
			this.busy.set(false);
		}
	}
}
