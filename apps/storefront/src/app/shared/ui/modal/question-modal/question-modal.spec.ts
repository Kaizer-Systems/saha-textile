import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { TranslocoService } from '@jsverse/transloco';
import { ModalDismissReasons, NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { ErrorService } from '@data-access/services/error.service';
import { QuestionsAnswersService } from '@data-access/services/questions-answers.service';

import { QuestionModal } from './question-modal';

const render = (email = '', platform = 'browser', result: Promise<unknown> = Promise.resolve('closed')) => {
	const open = vi.fn(() => ({ result }));
	const dismissAll = vi.fn();
	const ask = vi.fn(() => of<unknown>({}));
	const toastr = { success: vi.fn(), error: vi.fn() };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: NgbModal, useValue: { open, dismissAll } },
			{ provide: QuestionsAnswersService, useValue: { ask } },
			{ provide: AuthStore, useValue: { email: signal(email) } },
			{ provide: PLATFORM_ID, useValue: platform },
			{ provide: ToastrService, useValue: toastr },
			{ provide: ErrorService, useValue: { getClientErrorMessage: () => 'sent already' } },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		],
	});
	TestBed.overrideComponent(QuestionModal, { set: { imports: [], template: '' } });
	return { modal: TestBed.createComponent(QuestionModal).componentInstance, open, dismissAll, ask, toastr };
};
const product = { slug: 'red-saree' } as never;

describe('QuestionModal.openModal', () => {
	it('opens nothing on the server', async () => {
		const { modal, open } = render('', 'server');
		await modal.openModal(product);
		expect(open).not.toHaveBeenCalled();
	});

	it('prefills from the signed-in address', async () => {
		const { modal, open } = render('asha@b.co');
		await modal.openModal(product);
		expect(open).toHaveBeenCalledOnce();
		expect(modal.askerName.value).toBe('asha');
		expect(modal.askerEmail.value).toBe('asha@b.co');
	});

	it('leaves the fields empty for a guest', async () => {
		const { modal } = render();
		await modal.openModal(product);
		expect(modal.askerName.value).toBe('');
	});

	it.each([
		[ModalDismissReasons.ESC, 'Dismissed by pressing ESC'],
		[ModalDismissReasons.BACKDROP_CLICK, 'Dismissed by clicking on a backdrop'],
		['cross', 'Dismissed with: cross'],
	])('records how it was dismissed (%s)', async (reason, text) => {
		const { modal } = render('', 'browser', Promise.reject(reason));
		await modal.openModal(product);
		await Promise.resolve();
		await Promise.resolve();
		expect(modal.closeResult).toBe(text);
	});
});

describe('QuestionModal.submit', () => {
	const filled = () => {
		const parts = render();
		parts.modal.product = product;
		parts.modal.question.setValue('  Is it silk?  ');
		parts.modal.askerName.setValue(' Asha ');
		parts.modal.askerEmail.setValue(' a@b.co ');
		return parts;
	};

	it('sends the trimmed question, closes and thanks the shopper', () => {
		const { modal, ask, dismissAll, toastr } = filled();
		modal.stayAnonymous.setValue(true);
		modal.submit();
		expect(ask).toHaveBeenCalledWith({
			productSlug: 'red-saree',
			question: 'Is it silk?',
			askerName: 'Asha',
			askerEmail: 'a@b.co',
			isAnonymous: true,
		});
		expect(dismissAll).toHaveBeenCalledOnce();
		expect(toastr.success).toHaveBeenCalledWith('question_sent');
		expect(modal.question.value).toBe('');
	});

	it('says that the question was sent already and keeps what was typed; any other failure is said elsewhere', () => {
		const { modal, ask, dismissAll, toastr } = filled();
		const refusal = (path: string) => ({
			error: {
				error: {
					code: 'unprocessable',
					message: 'm',
					issues: [{ path: [path], code: 'once_c', message: 'm' }],
				},
			},
		});
		ask.mockReturnValueOnce(throwError(() => refusal('request')));
		modal.submit();
		expect(toastr.error).toHaveBeenCalledExactlyOnceWith('sent already');
		ask.mockReturnValueOnce(throwError(() => refusal('product')));
		modal.submit();
		expect(toastr.error).toHaveBeenCalledTimes(1);
		expect(dismissAll).not.toHaveBeenCalled();
		expect(modal.question.value).toBe('  Is it silk?  ');
	});

	it.each(['question', 'askerName', 'askerEmail'] as const)('needs %s', (field) => {
		const { modal, ask } = filled();
		modal[field].setValue(null);
		modal.submit();
		expect(ask).not.toHaveBeenCalled();
	});

	it('needs a product', () => {
		const { modal, ask } = filled();
		modal.product = undefined as never;
		modal.submit();
		modal.product = {} as never;
		modal.submit();
		expect(ask).not.toHaveBeenCalled();
	});
});
