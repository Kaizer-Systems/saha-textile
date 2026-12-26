import { isPlatformBrowser, AsyncPipe } from '@angular/common';
import { Component, DOCUMENT, computed, inject, PLATFORM_ID, Renderer2, signal, viewChild } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { firstMomentAfter, firstMomentOf } from '@saha-textile/core-domain/days';
import { Select2Data, Select2, Select2SearchEvent } from 'ng-select2-component';
import { Observable } from 'rxjs';

import { isoDay } from '@core/orders/orders.gateway';
import { SettingStore } from '@core/state/setting.store';
import { Params } from '@data-access/interfaces/core.interface';
import { IValues } from '@data-access/interfaces/setting.interface';
import { ITableConfig } from '@data-access/interfaces/table.interface';
import { injectAdminCustomerOrdersQuery } from '@data-access/queries/admin-customers.queries';
import { injectCustomerChoices } from '@data-access/queries/customer-choices';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { CurrencySymbolPipe } from '@shared/pipes/currency-symbol.pipe';
import { Button } from '@shared/ui/button/button';
import { ConfirmationModal } from '@shared/ui/modal/confirmation-modal/confirmation-modal';
import { Table } from '@shared/ui/table/table';

@Component({
	selector: 'app-customer-ledger',
	templateUrl: './customer-ledger.html',
	styleUrls: ['./customer-ledger.scss'],
	providers: [CurrencySymbolPipe],
	imports: [
		ReactiveFormsModule,
		PageWrapper,
		Select2,
		NumberDirective,
		HasPermissionDirective,
		Button,
		Table,
		ConfirmationModal,
		TranslocoModule,
		CurrencySymbolPipe,
		AsyncPipe,
	],
})
export class CustomerLedger {
	private document = inject<Document>(DOCUMENT);
	private renderer = inject(Renderer2);
	private formBuilder = inject(FormBuilder);

	private readonly customerId = signal<string | null>(null);
	private readonly customers = injectCustomerChoices(this.customerId);
	private readonly orderParams = signal<{
		page: number;
		pageSize: number;
		q?: string;
		startDate?: Date;
		endDate?: Date;
	}>({
		page: 1,
		pageSize: 24,
	});
	private readonly ordersQuery = injectAdminCustomerOrdersQuery(
		() => this.customerId(),
		() => this.orderParams(),
	);

	customers$: Observable<Select2Data> = toObservable(this.customers.choices);
	setting$: Observable<IValues | null> = toObservable(inject(SettingStore).setting);

	readonly ConfirmationModal = viewChild<ConfirmationModal>('confirmationModal');

	public form: FormGroup;
	public balance: number;
	public paginateInitialData: Params;
	public isBrowser: boolean;

	public tableConfig: ITableConfig = {
		columns: [
			{ title: 'No.', dataField: 'no', holds: 'count', type: 'no' },
			{ title: 'order_number', dataField: 'orderNumber', holds: 'number' },
			{ title: 'amount', dataField: 'totalAmount', holds: 'money', type: 'price' },
			{ title: 'status', dataField: 'status', holds: 'pill' },
			{ title: 'created_at', dataField: 'createdAt', holds: 'date', type: 'date' },
		],
		data: [],
		total: 0,
	};

	constructor() {
		const platformId = inject(PLATFORM_ID);

		this.isBrowser = isPlatformBrowser(platformId);

		this.form = this.formBuilder.group({
			consumer_id: new FormControl('', [Validators.required]),
			balance: new FormControl('', [Validators.required]),
		});

		this.form.controls['consumer_id'].valueChanges.subscribe((value) => {
			if (value) {
				this.customerId.set(value);
				this.renderer.addClass(this.document.body, 'loader-none');
			} else {
				this.customerId.set(null);
				this.balance = 0;
				this.tableConfig.data = [];
				this.tableConfig.total = 0;
				this.form.controls['balance'].reset();
			}
		});

		// Watch orders query changes to update table
		toObservable(
			computed(() => {
				const data = this.ordersQuery.data();
				if (data) {
					this.tableConfig.data = data.items.map((order) => ({
						...order,
						no: order.id,
					}));
					this.tableConfig.total = data.meta.total;
				}
			}),
		).subscribe();
	}

	searchCustomers(event: Select2SearchEvent) {
		// The list being searched stays in sight: the page's loader would cover it at every key.
		this.renderer.addClass(this.document.body, 'loader-none');
		this.customers.search(event.search);
	}

	/** Closed with something typed: the next opening starts from the whole list. */
	customersClosed(event: Select2) {
		if (event['innerSearchText']) this.customers.search('');
	}

	onTableChange(data?: Params) {
		if (!data) return;
		const page = data['page'] ? Number(data['page']) : 1;
		const pageSize = data['paginate'] ? Number(data['paginate']) : data['pageSize'] ? Number(data['pageSize']) : 24;
		const q = data['search'] ? String(data['search']) : undefined;
		// Both days picked count whole, on India's clock.
		const from = isoDay(data['start_date']);
		const to = isoDay(data['end_date']);
		const startDate = from ? new Date(firstMomentOf(from)) : undefined;
		const endDate = to ? new Date(firstMomentAfter(to)) : undefined;

		this.orderParams.set({ page, pageSize, q, startDate, endDate });
	}

	submit(_type: string) {
		this.form.markAllAsTouched();

		if (this.form.valid) {
			// Credit/debit have no backend yet — just reset the input.
			this.form.controls['balance'].reset();
		}
	}

	ngOnDestroy() {
		this.renderer.removeClass(this.document.body, 'loader-none');
	}
}
