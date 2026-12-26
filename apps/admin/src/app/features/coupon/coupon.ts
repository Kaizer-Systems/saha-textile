import { Component, effect, inject, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';

import { Params } from '@data-access/interfaces/core.interface';
import { ICoupon } from '@data-access/interfaces/coupon.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { injectCouponsQuery } from '@data-access/queries/coupon.queries';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Table } from '@shared/ui/table/table';

@Component({
	selector: 'app-coupon',
	templateUrl: './coupon.html',
	styleUrls: ['./coupon.scss'],
	imports: [PageWrapper, HasPermissionDirective, RouterModule, Table, TranslocoModule],
})
export class Coupon {
	router = inject(Router);

	private readonly params = signal<Params>({});
	readonly couponsQuery = injectCouponsQuery(() => this.params());

	public tableConfig: ITableConfig = {
		columns: [
			{ title: 'No.', dataField: 'no', holds: 'count', type: 'no' },
			{ title: 'code', dataField: 'code', holds: 'number', sortable: true, sort_direction: 'desc' },
			{
				title: 'created_at',
				dataField: 'created_at',
				holds: 'date',
				type: 'date',
				sortable: true,
				sort_direction: 'desc',
			},
			{ title: 'status', dataField: 'status', holds: 'pill', type: 'switch' },
		],
		rowActions: [
			{ label: 'edit', actionToPerform: 'edit', icon: 'ri-pencil-line', permission: 'coupon.edit' },
			{
				label: 'delete',
				actionToPerform: 'delete',
				icon: 'ri-delete-bin-line',
				permission: 'coupon.destroy',
			},
		],
		data: [] as ICoupon[],
		total: 0,
	};

	constructor() {
		effect(() => {
			const coupon = this.couponsQuery.data();
			this.tableConfig.data = coupon ? coupon.data : [];
			this.tableConfig.total = coupon ? coupon.total : 0;
		});
	}

	onTableChange(data?: Params) {
		this.params.set({ ...data });
	}

	onActionClicked(action: ITableClickedAction) {
		if (action.actionToPerform == 'edit') this.edit(action.data as ICoupon);
		else if (action.actionToPerform == 'status') this.status(action.data as ICoupon);
		else if (action.actionToPerform == 'delete') this.delete(action.data as ICoupon);
		else if (action.actionToPerform == 'deleteAll') this.deleteAll(action.data as number[]);
	}

	edit(data: ICoupon) {
		void this.router.navigateByUrl(`/coupon/edit/${data.id}`);
	}

	status(_data: ICoupon) {
		// Mock: status toggle has no backend yet.
	}

	delete(_data: ICoupon) {
		// Mock: delete has no backend yet.
	}

	deleteAll(_ids: number[]) {
		// Mock: bulk delete has no backend yet.
	}
}
