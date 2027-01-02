import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { QueryClient, injectQuery } from '@tanstack/angular-query-experimental';
import { firstValueFrom } from 'rxjs';

import { purchaseRefusal } from '@core/purchasing/purchase-refusal';
import { ShortDateTimePipe } from '@core/purchasing/purchasing-format';
import { STOCK_KEYS, StockGateway } from '@core/purchasing/stock.gateway';
import { NotificationService } from '@data-access/services/notification.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { FormFields } from '@shared/ui/form-fields/form-fields';
import { MadeFrom } from '@shared/util/made-from';

import type { ShopDetailsView } from '@saha-textile/contracts';

/** What is typed on this page and nowhere else. */
export interface ShopForm {
	phone: string;
	email: string;
}

export type ShopField = keyof ShopForm;

/** A detail shown here and typed on a page of its own, with the way to that page. */
export interface ShopFact {
	label: string;
	id: string;
	said: string;
	way: string;
	to: string;
}

/**
 * What is wrong with each box, as a translation key (the API checks the same rules again): a phone of 8–15 digits, an
 * email that looks like one. Either may stay empty.
 */
export function shopFormProblems(form: ShopForm): Partial<Record<ShopField, string>> {
	const problems: Partial<Record<ShopField, string>> = {};
	const phone = form.phone.trim();
	const digits = phone.replace(/\D/g, '').length;
	if (phone && (!/^[+\d][\d\s()-]*$/.test(phone) || digits < 8 || digits > 15)) problems.phone = 'shop_phone_shape';
	const email = form.email.trim();
	if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) problems.email = 'invalid_email';
	return problems;
}

/** The details typed elsewhere, in the page's order, each with the page it is changed on. */
export function shopFactsOf(view: ShopDetailsView): ShopFact[] {
	const company = { way: 'one_changed_company', to: '/setting/company' };
	const registrations = { way: 'one_changed_registrations', to: '/setting/gst-registrations' };
	const locations = { way: 'one_changed_locations', to: '/setting/locations' };
	const town = [view.city, view.pin].filter(Boolean).join(' ');
	const address = [view.address, town].filter(Boolean).join(', ');
	// The home State, blank while there is none (MC-05).
	const state = view.homeStateCode ? `${view.homeStateName} (${view.homeStateCode})` : '';
	return [
		{ label: 'gstin', id: 'shop_gstin', said: view.gstin ?? '', ...registrations },
		{ label: 'legal_name', id: 'shop_legal_name', said: view.legalName, ...company },
		{ label: 'trade_name', id: 'shop_trade_name', said: view.tradeName, ...company },
		{ label: 'address', id: 'shop_address', said: address, ...locations },
		{ label: 'state', id: 'shop_state', said: state, ...registrations },
		{ label: 'pan', id: 'shop_pan', said: view.pan ?? '', ...company },
	];
}

/** What the boxes show of the saved record. */
const boxesOf = ({ phone, email }: ShopForm): ShopForm => ({ phone, email });

/** What a save sends of the two boxes, without the spaces around them. */
const trimmed = ({ phone, email }: ShopForm): ShopForm => ({ phone: phone.trim(), email: email.trim() });

/**
 * Settings › Shop details (X04–X04D; purchases brief R3-1, owner round 2026-11-18). The phone and the email on documents
 * are typed here; the names, the GSTIN and the address are typed on a page of their own and only shown, with the way
 * there ("When a detail changes", approved 2026-12-31). Holders of Edit shop details see open boxes and Save; everyone
 * else with Settings access sees the same page read only (S1 A).
 */
@Component({
	selector: 'app-shop-details-settings',
	templateUrl: './shop-details.html',
	imports: [FormFields, FormsModule, PageWrapper, RouterModule, ShortDateTimePipe, TranslocoModule],
})
export class ShopDetailsSettings {
	private readonly gateway = inject(StockGateway);
	private readonly notifier = inject(NotificationService);
	private readonly transloco = inject(TranslocoService);
	private readonly queryClient = inject(QueryClient);
	/** The copy of the record the boxes were filled from: a save over a newer one is refused. */
	private readonly madeFrom = new MadeFrom<ShopForm>();

	readonly query = injectQuery(() => ({
		queryKey: STOCK_KEYS.shopDetails,
		queryFn: () => firstValueFrom(this.gateway.shopDetails()),
	}));
	readonly canEdit = computed(() => !!this.query.data()?.canEdit);
	readonly facts = computed(() => {
		const view = this.query.data();
		return view ? shopFactsOf(view) : [];
	});

	readonly form = signal<ShopForm | null>(null);
	/** Boxes the person has left once: their problems show from then on (both of them after a Save). */
	readonly touched = signal<ReadonlySet<ShopField>>(new Set());
	readonly busy = signal(false);
	readonly error = signal<string | null>(null);

	readonly problems = computed(() => {
		const form = this.form();
		return form ? shopFormProblems(form) : {};
	});
	readonly changed = computed(() => {
		const form = this.form();
		const saved = this.query.data();
		return !!form && !!saved && JSON.stringify(trimmed(form)) !== JSON.stringify(trimmed(saved));
	});
	/** Save is off while a box shows its problem; pressing it shows the rest. */
	readonly blocked = computed(() => !!this.problemOf('phone') || !!this.problemOf('email'));
	/** The fields still empty on the saved record, as one list in the reader's words. */
	readonly missingText = computed(() => {
		const names = (this.query.data()?.missing ?? []).map((field) => this.transloco.translate(FIELD_LABELS[field]));
		const lang = this.transloco.getActiveLang();
		return new Intl.ListFormat(lang === 'en' ? 'en-IN' : lang, { type: 'conjunction' }).format(names);
	});

	constructor() {
		effect(() => {
			const view = this.query.data();
			if (!view) return;
			const saved = boxesOf(view);
			const shown = untracked(this.form) ?? saved;
			if (this.madeFrom.fillsWith({ id: 'shop', updatedAt: view.updatedAt }, saved, shown)) this.form.set(saved);
		});
	}

	set(field: ShopField, value: string): void {
		this.form.update((form) => (form ? { ...form, [field]: value } : form));
	}

	touch(field: ShopField): void {
		this.touched.update((fields) => new Set([...fields, field]));
	}

	/** The problem a box shows: once it was left, or after a Save was tried. */
	problemOf(field: ShopField): string | null {
		return this.touched().has(field) ? (this.problems()[field] ?? null) : null;
	}

	cancel(): void {
		const view = this.query.data();
		if (view) {
			this.madeFrom.saved({ id: 'shop', updatedAt: view.updatedAt }, boxesOf(view));
			this.form.set(boxesOf(view));
		}
		this.touched.set(new Set());
		this.error.set(null);
	}

	async save(): Promise<void> {
		const form = this.form();
		if (!form || !this.canEdit() || !this.changed() || this.busy()) return;
		this.touched.set(new Set<ShopField>(['phone', 'email']));
		if (this.blocked()) return;
		this.error.set(null);
		this.busy.set(true);
		try {
			const body = { ...trimmed(form), expectedUpdatedAt: this.madeFrom.expectedUpdatedAt };
			const next = await firstValueFrom(this.gateway.saveShopDetails(body));
			this.madeFrom.saved({ id: 'shop', updatedAt: next.updatedAt }, form);
			this.queryClient.setQueryData(STOCK_KEYS.shopDetails, next);
			this.touched.set(new Set());
			this.notifier.showSuccess(this.transloco.translate('shop_details_saved'));
		} catch (error) {
			this.error.set(purchaseRefusal(error, this.transloco));
		} finally {
			this.busy.set(false);
		}
	}
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
	gstin: 'gstin',
	legalName: 'legal_name',
	address: 'address',
	city: 'city',
	pin: 'pin_code',
};
