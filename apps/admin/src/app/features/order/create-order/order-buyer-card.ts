import { Component, computed, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import {
	Select2,
	Select2Data,
	Select2OptionDirective,
	Select2SearchEvent,
	Select2UpdateEvent,
} from 'ng-select2-component';
import { firstValueFrom } from 'rxjs';

import { currencyDisplayName } from '@core/fx/fx.gateway';
import { OrderDraftStore, type DraftBuyer } from '@core/orders/order-draft.store';
import { OrdersGateway, injectOrderCurrenciesQuery } from '@core/orders/orders.gateway';
import { RupeesPipe } from '@core/purchasing/purchasing-format';
import { NotificationService } from '@data-access/services/notification.service';
import { BusinessFormPopup } from '@features/business/business-form-popup';
import { AddCustomerModal } from '@features/order/checkout/modal/add-customer-modal/add-customer-modal';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { TitleCaseDirective } from '@shared/directives/title-case.directive';

import { CounterCustomerPopup } from './counter-customer-popup';
import { type CounterBillBuyer, CounterDesk } from './counter-desk';

import type { Business, BusinessBuyerOption, CustomerBuyerOption } from '@saha-textile/contracts';

/** The counter's walk-in customer, as the picker shows it (picture 12): no account, the default. */
export const WALK_IN = 'walk_in';
/** A buyer added at the counter with phone and name only. */
export const BILL_BUYER = 'bill';

/** The words a picked buyer shows in the picker (oc01, oc03). */
export function buyerLabel(buyer: DraftBuyer): string {
	if (buyer.kind === 'person') {
		const { customer } = buyer;
		return [customer.name, customer.email, customer.phone].filter((part) => !!part).join(' · ');
	}
	const { business } = buyer;
	const name =
		business.tradeName && business.tradeName !== business.legalName
			? `${business.tradeName} (${business.legalName})`
			: business.legalName;
	return [name, business.gstin ? `GSTIN ${business.gstin}` : null, business.phone]
		.filter((part) => !!part)
		.join(' · ');
}

/**
 * "Order for" on Create order (brief oc01–oc03; owner 2026-11-20): Shop customer or Business, found
 * with the admin's search select (select2) by name, phone or email, or a business by name, phone or
 * GSTIN, searched on the server as staff type; the currency, switchable at any time. A business
 * shows its credit, standing and the GSTIN its invoices go to.
 *
 * At the counter (`counter`; Order to Invoice brief, picture 12) the same three controls hold the counter's buyer
 * (`CounterDesk`): the customer starts as "Walk-in customer", a phone number finds a past buyer, "+ Add customer"
 * takes a phone and a name only; Business finds a business by its GSTIN and fills in its name and address; the
 * currency stays rupees. The address appears only when the bill needs one.
 */
@Component({
	selector: 'app-order-buyer-card',
	templateUrl: './order-buyer-card.html',
	imports: [
		AddCustomerModal,
		FormsModule,
		HasPermissionDirective,
		RupeesPipe,
		Select2,
		Select2OptionDirective,
		TitleCaseDirective,
		TranslocoModule,
	],
})
export class OrderBuyerCard {
	readonly draft = inject(OrderDraftStore);
	readonly desk = inject(CounterDesk);
	private readonly gateway = inject(OrdersGateway);
	private readonly transloco = inject(TranslocoService);
	private readonly modals = inject(NgbModal);
	private readonly notifier = inject(NotificationService);

	/** Picture 12: the card in counter mode. */
	readonly counter = input(false);
	readonly kind = computed(() => (this.counter() ? this.desk.kind() : this.draft.buyerKind()));
	/** A counter sale is always in rupees. */
	readonly currency = computed(() => (this.counter() ? 'INR' : this.draft.currency()));

	readonly currencies = injectOrderCurrenciesQuery();
	readonly addCustomer = viewChild<AddCustomerModal>('addCustomerModal');

	private readonly found = signal<Array<CustomerBuyerOption | BusinessBuyerOption>>([]);
	private timer: ReturnType<typeof setTimeout> | null = null;
	private asked = 0;

	readonly business = computed(() => {
		const buyer = this.draft.buyer();
		return buyer?.kind === 'business' ? buyer.business : null;
	});
	/** The counter's buyer as the picker shows it; none is the walk-in customer (or no business yet). */
	readonly counterChosen = computed<{ value: string; label: string } | null>(() => {
		const desk = this.desk;
		if (desk.kind() === 'business') {
			const business = desk.business();
			return business ? { value: business.id, label: buyerLabel({ kind: 'business', business }) } : null;
		}
		const customer = desk.customer();
		if (customer) return { value: customer.id, label: buyerLabel({ kind: 'person', customer }) };
		const bill = desk.billBuyer();
		return bill ? { value: BILL_BUYER, label: `${bill.name} · ${bill.phone}` } : null;
	});
	/** The picker's rows: the current buyer first, so it stays shown, then what the search found. */
	readonly options = computed<Select2Data>(() => {
		const rows: Select2Data = [];
		const counter = this.counter();
		const buyer = counter ? null : this.draft.buyer();
		const chosen = counter
			? this.counterChosen()
			: buyer
				? { value: this.idOf(buyer), label: buyerLabel(buyer) }
				: null;
		if (chosen) rows.push(chosen);
		if (counter && this.desk.kind() === 'person')
			rows.push({ value: WALK_IN, label: this.transloco.translate('counter_walk_in') });
		for (const row of this.found()) {
			if (chosen && row.id === chosen.value) continue;
			rows.push({ value: row.id, label: buyerLabel(this.asBuyer(row)) });
		}
		return rows;
	});
	readonly selected = computed(() => {
		if (this.counter()) return this.counterChosen()?.value ?? (this.desk.kind() === 'person' ? WALK_IN : null);
		const buyer = this.draft.buyer();
		return buyer ? this.idOf(buyer) : null;
	});
	readonly currencyRows = computed(() =>
		[...(this.currencies.data() ?? [])]
			.filter((row) => row.enabled)
			.sort((a, b) => (a.code === 'INR' ? -1 : b.code === 'INR' ? 1 : a.code.localeCompare(b.code))),
	);
	/** oc02: what a foreign-currency cart is priced at. */
	readonly rateNote = computed(() => {
		const code = this.draft.currency();
		const row = this.currencyRows().find((currency) => currency.code === code);
		if (!row || code === 'INR') return null;
		return { symbol: row.symbol, perUnit: Math.round((1 / row.rateFromINR) * 100) / 100 };
	});

	currencyName(code: string): string {
		return currencyDisplayName(code, this.transloco.getActiveLang(), (key) => this.transloco.translate(key));
	}

	setKind(kind: 'person' | 'business'): void {
		if (this.counter()) this.desk.setKind(kind);
		else this.draft.setBuyerKind(kind);
		this.found.set([]);
	}

	search(event: Select2SearchEvent): void {
		const q = event.search.trim();
		if (this.timer) clearTimeout(this.timer);
		if (!q) {
			this.found.set([]);
			return;
		}
		this.timer = setTimeout(() => void this.lookUp(q), 300);
	}

	pick(event: Select2UpdateEvent): void {
		const id = event.value === null || event.value === undefined ? '' : String(event.value);
		if (this.counter()) {
			this.pickAtCounter(id);
			return;
		}
		if (!id) {
			this.draft.setBuyer(null);
			return;
		}
		const current = this.draft.buyer();
		if (current && this.idOf(current) === id) return;
		const row = this.found().find((option) => option.id === id);
		if (row) this.draft.setBuyer(this.asBuyer(row));
	}

	clear(): void {
		this.draft.setBuyer(null);
	}

	/** Cleared, or Walk-in customer picked: the walk-in again; a found buyer becomes the bill's. */
	private pickAtCounter(id: string): void {
		if (id === this.counterChosen()?.value) return;
		const row = this.found().find((option) => option.id === id);
		if (!row) {
			if (!id || id === WALK_IN) this.desk.walkIn();
			return;
		}
		if ('legalName' in row) this.desk.pickBusiness(row);
		else this.desk.pickCustomer(row);
	}

	/** At the counter: phone and name only, kept on the bill (no account); elsewhere the Add customer pop-up. */
	async newCustomer(): Promise<void> {
		if (!this.counter()) {
			await this.addCustomer()?.openModal();
			return;
		}
		const popup = this.modals.open(CounterCustomerPopup, {
			centered: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'counter_customer_title',
		});
		const added = (await popup.result.catch(() => null)) as CounterBillBuyer | null;
		if (added) this.desk.setBillBuyer(added);
	}

	/**
	 * "+ Add business" (owner, 23 Dec 2026: "save it first ... as a popup ... without leaving the order screen"): the
	 * business form in a pop-up. The business saved becomes the buyer, found as the Business box finds it (its legal
	 * name, GSTIN and saved address fill in at the counter); the cart stays. Cancel leaves the bill as it was.
	 */
	async newBusiness(): Promise<void> {
		const popup = this.modals.open(BusinessFormPopup, {
			centered: true,
			size: 'xl',
			scrollable: true,
			windowClass: 'theme-modal',
			ariaLabelledBy: 'business_form_popup_title',
		});
		const saved = (await popup.result.catch(() => null)) as Business | null;
		if (saved) await this.chooseSaved(saved);
	}

	/** The business just saved as the buyer; one that doesn't buy from us, or isn't found, is said so. */
	private async chooseSaved(saved: Business): Promise<void> {
		const name = saved.tradeName || saved.legalName;
		if (!saved.roles.customer) {
			this.notifier.showWarning(this.transloco.translate('ord_added_business_not_buyer', { name }));
			return;
		}
		const rows = await firstValueFrom(this.gateway.searchBusinesses(saved.gstin ?? saved.legalName)).catch(
			() => [] as BusinessBuyerOption[],
		);
		this.pickSaved(
			name,
			rows.find((row) => row.id === saved.id),
		);
	}

	/** Kept out of the async chooseSaved() so V8 counts both outcomes (it miscounts a branch right after an await). */
	private pickSaved(name: string, row: BusinessBuyerOption | undefined): void {
		if (!row) {
			this.notifier.showWarning(this.transloco.translate('ord_added_business_find_it', { name }));
			return;
		}
		if (this.counter()) this.desk.pickBusiness(row);
		else this.draft.setBuyer({ kind: 'business', business: row });
	}

	private async lookUp(q: string): Promise<void> {
		const asked = ++this.asked;
		const kind = this.kind();
		try {
			const rows =
				kind === 'person'
					? await firstValueFrom(this.gateway.searchCustomers(q))
					: await firstValueFrom(this.gateway.searchBusinesses(q));
			this.showIfNewest(asked, rows);
		} catch {
			this.showIfNewest(asked, []);
		}
	}

	/**
	 * Only the newest search's answer is shown; an older one arriving late is dropped. Kept out of the async lookUp()
	 * so V8 counts both outcomes (it miscounts a branch right after an await).
	 */
	private showIfNewest(asked: number, rows: Array<CustomerBuyerOption | BusinessBuyerOption>): void {
		if (asked === this.asked) this.found.set(rows);
	}

	private idOf(buyer: DraftBuyer): string {
		return buyer.kind === 'person' ? buyer.customer.id : buyer.business.id;
	}

	private asBuyer(row: CustomerBuyerOption | BusinessBuyerOption): DraftBuyer {
		return 'legalName' in row ? { kind: 'business', business: row } : { kind: 'person', customer: row };
	}
}
