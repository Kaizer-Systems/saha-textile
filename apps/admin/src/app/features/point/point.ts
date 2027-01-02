import { isPlatformBrowser, AsyncPipe } from '@angular/common';
import { Component, DOCUMENT, inject, PLATFORM_ID, Renderer2, signal, viewChild } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { FormBuilder, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslocoModule } from '@jsverse/transloco';
import { Select2Data, Select2, Select2SearchEvent } from 'ng-select2-component';
import { Observable } from 'rxjs';

import { Params } from '@data-access/interfaces/core.interface';
import { ITransactionsData } from '@data-access/interfaces/point.interface';
import { ITableConfig } from '@data-access/interfaces/table.interface';
import { injectCustomerChoices } from '@data-access/queries/customer-choices';
import { PointService } from '@data-access/services/point.service';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { NumberDirective } from '@shared/directives/numbers-only.directive';
import { Button } from '@shared/ui/button/button';
import { ConfirmationModal } from '@shared/ui/modal/confirmation-modal/confirmation-modal';
import { Table } from '@shared/ui/table/table';

@Component({
	selector: 'app-point',
	templateUrl: './point.html',
	styleUrls: ['./point.scss'],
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
		AsyncPipe,
	],
})
export class Point {
	private document = inject<Document>(DOCUMENT);
	private renderer = inject(Renderer2);
	private pointService = inject(PointService);
	private formBuilder = inject(FormBuilder);

	/**
	 * The live customer directory, not the Fastkart `user.json` fixture this page shipped with.
	 *
	 * Same query and same mapping the Customer Ledger already uses — the two pages pick a
	 * customer for the same reason, so they read the same source. Retiring the fixture removed
	 * the last caller of the mock service, and with it the second thing in this app named for
	 * customers that was not the customer API.
	 */
	private readonly customerId = signal<string | null>(null);
	private readonly customers = injectCustomerChoices(this.customerId);
	users$: Observable<Select2Data> = toObservable(this.customers.choices);

	readonly ConfirmationModal = viewChild<ConfirmationModal>('confirmationModal');

	public form: FormGroup;
	public balance: number = 0.0;
	public paginateInitialData: Params;
	public isBrowser: boolean;

	public tableConfig = {
		columns: [
			{ title: 'No.', dataField: 'no', holds: 'count', type: 'no' },
			{ title: 'points', dataField: 'amount', holds: 'count' },
			{ title: 'type', dataField: 'type_status', holds: 'pill', html: true },
			{ title: 'remark', dataField: 'detail', holds: 'text' },
			{ title: 'created_at', dataField: 'created_at', holds: 'date', type: 'date' },
		],
		data: [] as ITransactionsData[],
		total: 0,
	} satisfies ITableConfig<ITransactionsData>;

	constructor() {
		const platformID = inject(PLATFORM_ID);

		this.isBrowser = isPlatformBrowser(platformID);
		this.form = this.formBuilder.group({
			consumer_id: new FormControl('', [Validators.required]),
			balance: new FormControl('', [Validators.required]),
		});

		this.form.controls['consumer_id'].valueChanges.subscribe((value) => {
			this.customerId.set(value || null);
			if (value) {
				this.paginateInitialData['consumer_id'] = value;
				this.loadTransactions(this.paginateInitialData);
				this.renderer.addClass(this.document.body, 'loader-none');
			} else {
				this.balance = 0;
				this.tableConfig.data = [];
				this.tableConfig.total = 0;
				this.form.controls['balance'].reset();
			}
		});
	}

	private loadTransactions(params: Params) {
		this.pointService.getUserTransaction(params).subscribe((point) => {
			const transactions = point?.transactions?.data?.filter((element: ITransactionsData) => {
				element.type_status = element.type
					? `<div class="status-${element.type}"><span>${element.type.replace(/_/g, ' ')}</span></div>`
					: '-';
				return element;
			});
			this.balance = point ? point.balance : 0.0;
			this.tableConfig.data = point ? transactions : [];
			this.tableConfig.total = point ? point.transactions.total : 0;
		});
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
		this.paginateInitialData = data!;
		let vendor_id = this.form.controls['consumer_id']?.value;
		this.paginateInitialData['consumer_id'] = vendor_id;
		if (vendor_id) {
			this.loadTransactions(this.paginateInitialData);
		}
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
