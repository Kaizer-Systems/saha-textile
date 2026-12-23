import { HttpClient } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';

import { ToastrService } from '@damjantonkli/ngx-toastr';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { NotificationService } from './notification.service';

/** A toast's title line, fix link and "who can do it" (brief "Dropdowns, alerts and screen polish", N4–N6). */
describe('NotificationService: the toast extras', () => {
	const setup = () => {
		const toastr = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: HttpClient, useValue: {} },
				{ provide: ToastrService, useValue: toastr },
				{ provide: NgbModal, useValue: { dismissAll: vi.fn() } },
			],
		});
		return { service: TestBed.inject(NotificationService), toastr };
	};

	it('sends the title, the fix and who can do it to the toast', () => {
		const { service, toastr } = setup();
		const fix = { label: 'Add one in Settings › Cash boxes', link: '/setting/cash-boxes' };
		service.showError('Today’s sheet needs a cash box.', { title: 'No cash box yet', fix, who: 'Ask the owner.' });
		expect(toastr.error).toHaveBeenCalledWith('Today’s sheet needs a cash box.', 'No cash box yet', {
			payload: { fix, who: 'Ask the owner.' },
		});
		service.showSuccess('Settled for 11 Dec.', { title: 'Settled' });
		expect(toastr.success).toHaveBeenCalledWith('Settled for 11 Dec.', 'Settled', {
			payload: { fix: undefined, who: undefined },
		});
	});

	it('raises the amber toast with its title and fix link, a plain one without, and none with nothing to say (B7-RF3)', () => {
		const { service, toastr } = setup();
		const fix = { label: 'Open RF/26-27/000018', link: '/accounts/refund-vouchers/rf_18' };
		service.showWarning('The gateway refused ₹3,250.', { title: 'Cancelled; one refund was refused', fix });
		expect(toastr.warning).toHaveBeenCalledWith(
			'The gateway refused ₹3,250.',
			'Cancelled; one refund was refused',
			{
				payload: { fix, who: undefined },
			},
		);
		service.showWarning('Not saved yet.');
		expect(toastr.warning).toHaveBeenLastCalledWith('Not saved yet.');
		service.showWarning('  ');
		expect(toastr.warning).toHaveBeenCalledTimes(2);
	});
});
