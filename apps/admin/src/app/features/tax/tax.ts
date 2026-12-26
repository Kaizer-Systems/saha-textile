import { Component, effect, inject, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';

import { Params } from '@data-access/interfaces/core.interface';
import { ITableClickedAction, ITableConfig } from '@data-access/interfaces/table.interface';
import { ITax } from '@data-access/interfaces/tax.interface';
import { injectTaxesQuery } from '@data-access/queries/tax.queries';
import { PageWrapper } from '@layout/page-wrapper/page-wrapper';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { Table } from '@shared/ui/table/table';

@Component({
	selector: 'app-tax',
	templateUrl: './tax.html',
	styleUrls: ['./tax.scss'],
	imports: [PageWrapper, HasPermissionDirective, RouterModule, Table, TranslocoModule],
})
export class Tax {
	router = inject(Router);

	private readonly params = signal<Params>({});
	readonly taxesQuery = injectTaxesQuery(() => this.params());

	public tableConfig: ITableConfig<ITax> = {
		columns: [
			{ title: 'No.', dataField: 'no', holds: 'count', type: 'no' },
			{ title: 'name', dataField: 'name', holds: 'name', sortable: true, sort_direction: 'desc' },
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
			{ label: 'edit', actionToPerform: 'edit', icon: 'ri-pencil-line', permission: 'tax.edit' },
			{
				label: 'delete',
				actionToPerform: 'delete',
				icon: 'ri-delete-bin-line',
				permission: 'tax.destroy',
			},
		],
		data: [] as ITax[],
		total: 0,
	};

	constructor() {
		effect(() => {
			const tax = this.taxesQuery.data();
			this.tableConfig.data = tax ? tax.data : [];
			this.tableConfig.total = tax ? tax.total : 0;
		});
	}

	onTableChange(data?: Params) {
		this.params.set({ ...data });
	}

	onActionClicked(action: ITableClickedAction) {
		if (action.actionToPerform == 'edit') this.edit(action.data as ITax);
		else if (action.actionToPerform == 'status') this.status(action.data as ITax);
		else if (action.actionToPerform == 'delete') this.delete(action.data as ITax);
		else if (action.actionToPerform == 'deleteAll') this.deleteAll(action.data as number[]);
	}

	edit(data: ITax) {
		void this.router.navigateByUrl(`/tax/edit/${data.id}`);
	}

	status(_data: ITax) {
		// Mock: status toggle has no backend yet.
	}

	delete(_data: ITax) {
		// Mock: delete has no backend yet.
	}

	deleteAll(_ids: number[]) {
		// Mock: bulk delete has no backend yet.
	}
}
