import { AsyncPipe } from '@angular/common';
import { Component, TemplateRef, computed, inject, signal, viewChild } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { Select2Data, Select2 } from 'ng-select2-component';
import { Observable } from 'rxjs';

import { injectCountryList } from '@core/geo/geo.gateway';
import { IShipping } from '@data-access/interfaces/shipping.interface';
import { injectCountriesQuery } from '@data-access/queries/country.queries';
import { Button } from '@shared/ui/button/button';
import { numberedCountries } from '@shared/util/numbered-countries';

@Component({
	selector: 'app-shipping-country-modal',
	templateUrl: './shipping-country-modal.html',
	styleUrls: ['./shipping-country-modal.scss'],
	imports: [ReactiveFormsModule, Select2, Button, TranslocoModule, AsyncPipe],
})
export class ShippingCountryModal {
	private modalService = inject(NgbModal);
	private formBuilder = inject(FormBuilder);

	private readonly countriesQuery = injectCountriesQuery();
	private readonly countries = injectCountryList();
	/** The saved rule's own country: stays in the list when it is no longer one we offer. */
	private readonly savedCountry = signal<string | undefined>(undefined);
	countries$: Observable<Select2Data> = toObservable(
		computed(() =>
			numberedCountries(this.countries(), this.countriesQuery.data() ?? [], this.savedCountry()).map(
				(country) => ({ label: country.name, value: country.id }),
			),
		),
	);

	public closeResult: string;
	public modalOpen: boolean = false;
	public form: FormGroup;
	public data: IShipping | null;

	readonly CountryShippingModal = viewChild<TemplateRef<string>>('countryShippingModal');

	constructor() {
		this.form = this.formBuilder.group({
			country_id: new FormControl('', [Validators.required]),
			status: new FormControl(1),
		});
	}

	async openModal(data?: IShipping) {
		this.modalOpen = true;
		this.data = null;
		this.savedCountry.set(data?.country?.iso_3166_2);
		if (data) {
			this.data = data;
			this.form.patchValue({ country_id: data?.country_id, status: data?.status });
		}
		this.modalService
			.open(this.CountryShippingModal(), {
				ariaLabelledBy: 'Shipping-country-Modal',
				centered: true,
				windowClass: 'theme-modal',
			})
			.result.then(
				(result) => {
					`Result ${result}`;
				},
				(reason) => {
					this.closeResult = `Dismissed ${this.getDismissReason(reason)}`;
				},
			);
	}

	private getDismissReason(reason: ModalDismissReasons): string {
		if (reason === ModalDismissReasons.ESC) {
			return 'by pressing ESC';
		} else if (reason === ModalDismissReasons.BACKDROP_CLICK) {
			return 'by clicking on a backdrop';
		} else {
			return `with: ${reason}`;
		}
	}

	submit() {
		this.form.markAllAsTouched();

		if (this.form.valid) {
			// Create/update have no backend yet — just close the modal.
			this.form.controls['country_id'].reset();
			this.modalService.dismissAll();
		}
	}

	ngOnDestroy() {
		if (this.modalOpen) {
			this.modalService.dismissAll();
		}
	}
}
