import { Component, computed, inject, signal } from '@angular/core';

import { TranslocoModule, TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { firstValueFrom } from 'rxjs';

import { CheckoutGateway } from '@core/checkout/checkout.gateway';
import { AccountStore } from '@core/state/account.store';
import { splitPhone } from '@data-access/adapters/customer-to-account-user';
import { ICustomerAddress } from '@data-access/interfaces/customer.interface';
import { ShopAddressForm, type PostalAddressDraft } from '@shared/ui/shop-address-form/shop-address-form';
import { refusedCountry } from '@shared/util/country-rows';
import { saidRefusalKey } from '@shared/util/said-refusals';

import type { PostalAddressInput } from '@saha-textile/contracts';

/**
 * A saved address back in the form's fields. The form has one line for the street, so a second line saved elsewhere
 * (the admin's form has an Area) joins it, as the address card shows it: nothing the shopper cannot see is saved.
 * An address from before the country rules has one phone string and maybe no codes: its phone is split, and the State
 * stays to be picked (never guessed from its name).
 */
export function draftOfSaved(row: ICustomerAddress): Partial<PostalAddressDraft> {
	const older = row.phone?.trim().startsWith('+')
		? splitPhone(row.phone)
		: { countryCode: undefined, national: row.phone ?? '' };
	const callingCode = row.mobile?.countryCallingCode ?? older.countryCode;
	return {
		fullName: row.fullName,
		countryCode: row.countryCode ?? (/^[A-Z]{2}$/i.test(row.country) ? row.country.toUpperCase() : 'IN'),
		...(callingCode ? { callingCode } : {}),
		mobile: row.mobile?.number ?? older.national,
		...(row.altMobile ? { altCallingCode: row.altMobile.countryCallingCode, altMobile: row.altMobile.number } : {}),
		line1: [row.line1, row.line2].filter(Boolean).join(', '),
		landmark: row.landmark ?? '',
		postalCode: row.postalCode,
		city: row.city,
		subdivisionCode: row.subdivisionCode ?? '',
	};
}

/**
 * Add or edit a saved address (orders brief shop15, shop16; DEC-ADDRESS): Name this address, then the
 * shop's address form with the country rules (the country picks the State list and the phone code),
 * and "Make this my default address". Saved through the checked address-book routes.
 */
@Component({
	selector: 'app-shop-address-popup',
	template: `
		<div class="modal-header">
			<h5 class="modal-title">{{ (addressId() ? 'adr_edit_address' : 'add_address') | transloco }}</h5>
			<button
				type="button"
				class="btn-close"
				[title]="'close' | transloco"
				(click)="modal.dismiss()"
			>
				<i class="ri-close-line"></i>
			</button>
		</div>
		<div class="modal-body address-form">
			<app-shop-address-form
				[idPrefix]="'shop_address'"
				[initial]="initial()"
				(changed)="address.set($event)"
			>
				<div
					class="col-md-6"
					addressFirst
				>
					<label
						class="form-label"
						for="shop_address_label"
					>
						{{ 'chk_name_this_address' | transloco }}
					</label>
					<input
						class="form-control"
						id="shop_address_label"
						maxlength="80"
						[value]="label()"
						(input)="label.set($any($event.target).value)"
					/>
					<p class="small text-muted mb-0">{{ 'adr_name_hint' | transloco }}</p>
				</div>
			</app-shop-address-form>
			<div class="form-check mt-3">
				<input
					class="form-check-input"
					type="checkbox"
					id="shop_address_default"
					[checked]="isDefault()"
					(change)="isDefault.set($any($event.target).checked)"
				/>
				<label
					class="form-check-label"
					for="shop_address_default"
				>
					{{ 'adr_make_default' | transloco }}
				</label>
			</div>
			@if (refusal(); as why) {
				<p class="small text-danger mt-2 mb-0">{{ why.key | transloco: why }}</p>
			}
		</div>
		<div class="modal-footer">
			<button
				type="button"
				class="btn btn-md btn-theme-outline fw-bold"
				(click)="modal.dismiss()"
			>
				{{ 'ret_close' | transloco }}
			</button>
			<button
				type="button"
				class="btn theme-bg-color btn-md fw-bold text-light"
				[disabled]="!ready() || busy()"
				(click)="save()"
			>
				{{ 'adr_save_address' | transloco }}
			</button>
		</div>
	`,
	imports: [ShopAddressForm, TranslocoModule],
})
export class ShopAddressPopup {
	readonly modal = inject(NgbActiveModal);
	private readonly gateway = inject(CheckoutGateway);
	private readonly account = inject(AccountStore);
	private readonly transloco = inject(TranslocoService);

	readonly addressId = signal<string | null>(null);
	/** What the form opens with: the saved address, or nothing for a new one. */
	readonly initial = signal<Partial<PostalAddressDraft> | null>(null);
	readonly label = signal('');
	readonly isDefault = signal(false);
	readonly address = signal<PostalAddressInput | null>(null);
	readonly busy = signal(false);
	/** Why the address was not saved: the country we don't offer, by its name; saved already; else only that it was not. */
	readonly refusal = signal<{ key: string; country?: string } | null>(null);
	readonly ready = computed(() => !!this.address() && !!this.label().trim());

	start(
		row: { address_id?: string; title?: string; is_default?: boolean; saved?: ICustomerAddress } | null,
		firstAddress: boolean,
	): void {
		this.addressId.set(row?.address_id ?? null);
		this.initial.set(row?.saved ? draftOfSaved(row.saved) : null);
		this.label.set(row?.title ?? '');
		this.isDefault.set(row ? !!row.is_default : firstAddress);
	}

	async save(): Promise<void> {
		const address = this.address();
		if (!address || !this.ready()) return;
		this.busy.set(true);
		this.refusal.set(null);
		try {
			await firstValueFrom(
				this.gateway.saveAddress(this.addressId(), {
					...address,
					label: this.label().trim(),
					isDefault: this.isDefault(),
				}),
			);
			this.account.loadUser();
			this.modal.close(true);
		} catch (error) {
			const named = refusedCountry(error, this.transloco.getActiveLang());
			const failed = saidRefusalKey(error) ?? 'adr_not_saved';
			this.refusal.set({ key: named.country ? 'country_not_offered' : failed, ...named });
		} finally {
			this.busy.set(false);
		}
	}
}
