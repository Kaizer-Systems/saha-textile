import { Component, TemplateRef, inject, input, output, viewChild } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap';

import { ITableClickedAction } from '@data-access/interfaces/table.interface';

import { Button } from '../../button/button';

@Component({
	selector: 'app-confirmation-modal',
	templateUrl: './confirmation-modal.html',
	styleUrls: ['./confirmation-modal.scss'],
	imports: [Button, TranslocoModule],
})
export class ConfirmationModal {
	private modalService = inject(NgbModal);

	public closeResult: string;
	public modalOpen: boolean = false;
	public userAction: ITableClickedAction;

	readonly ConfirmationModal = viewChild<TemplateRef<unknown>>('confirmationModal');

	/** What is asked, as a word key, where the general question doesn't say enough. */
	readonly message = input('confirmation_massage');

	readonly confirmed = output<ITableClickedAction>();

	/** `data` and `value` go back unchanged with the answer, for the screen that asked. */
	async openModal(action: string, data?: unknown, value?: unknown) {
		this.modalOpen = true;
		this.userAction = {
			actionToPerform: action,
			data: data,
			value: value,
		};
		this.modalService
			.open(this.ConfirmationModal(), {
				ariaLabelledBy: 'Confirmation-Modal',
				centered: true,
				windowClass: 'theme-modal text-center',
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

	confirm(modal: NgbModalRef) {
		modal.close('confirm');
		this.modalOpen = false;
		this.confirmed.emit(this.userAction);
	}

	ngOnDestroy() {
		if (this.modalOpen) {
			this.modalService.dismissAll();
		}
	}
}
