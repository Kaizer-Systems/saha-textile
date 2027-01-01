import { inject, Injectable } from '@angular/core';

import { NgbModal, type NgbModalRef } from '@ng-bootstrap/ng-bootstrap';

import { refusalCode } from '@core/accounts/books-refusal';

import { DetailChangePopup, type DetailAnswered } from './detail-change-popup';

import type { DetailQuestion } from './detail-question';
import type { DetailChange } from '@saha-textile/contracts';

/**
 * Saves a record whose name, address or number papers carry ("When a detail changes", approved 31 Dec 2026). The API
 * decides whether anything has to be asked: only then the window opens, and the record is saved with its answer.
 */
@Injectable({ providedIn: 'root' })
export class DetailChanges {
	private readonly modals = inject(NgbModal);

	/**
	 * What was saved and how it was answered; null when the window was left, and the form stands as it was typed. A refusal
	 * that isn't about the answer is the form's to say. `instead`: a form that is a pop-up itself, whose place it takes.
	 */
	async save<Saved>(
		question: DetailQuestion,
		save: (change: DetailChange | null) => Promise<Saved>,
		instead?: NgbModalRef,
	): Promise<{ saved: Saved; change: DetailChange | null } | null> {
		try {
			return { saved: await save(null), change: null };
		} catch (error) {
			if (refusalCode(error) !== 'detail_change_needed') throw error;
		}
		// Its backdrop too: two of them would darken the page twice.
		instead?.update({ windowClass: 'd-none', backdropClass: 'd-none' });
		const popup = this.modals.open(DetailChangePopup, {
			centered: true,
			size: 'lg',
			ariaLabelledBy: 'chg_title',
			beforeDismiss: () => !(popup.componentInstance as DetailChangePopup).busy(),
		});
		(popup.componentInstance as DetailChangePopup).start(question, save);
		const done = (await popup.result.catch(() => null)) as DetailAnswered<Saved> | null;
		if (done?.saved) return { saved: done.saved, change: done.change };
		instead?.update({ windowClass: '', backdropClass: '' });
		if (done) throw done.error;
		return null;
	}
}
