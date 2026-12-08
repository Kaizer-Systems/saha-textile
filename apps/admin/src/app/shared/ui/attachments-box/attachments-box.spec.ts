import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { TranslocoTestingModule } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { FmPicker } from '@features/media/file-manager/fm-picker';

import { AttachmentsBox } from './attachments-box';

import type { AttachmentLink, VoucherAttachment } from '@saha-textile/contracts';

/** Brief 26 revision 10, H6: the files kept with an expense bill or a self-invoice. */

@Component({
	imports: [AttachmentsBox],
	template: `
		<app-attachments-box
			idPrefix="eb"
			[files]="files()"
			[readOnly]="readOnly()"
			(changed)="changes.push($event)"
		/>
	`,
})
class Host {
	readonly files = signal<AttachmentLink[]>([]);
	readonly readOnly = signal(false);
	readonly changes: VoucherAttachment[][] = [];
}

function setup(picked: unknown) {
	const start = vi.fn();
	const modals = {
		open: vi.fn(() => ({
			componentInstance: { start },
			result: picked === 'dismissed' ? Promise.reject(new Error('dismissed')) : Promise.resolve(picked),
		})),
	};
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		imports: [Host, TranslocoTestingModule.forRoot({ langs: { en: {} } })],
		providers: [{ provide: NgbModal, useValue: modals }],
	});
	const fixture = TestBed.createComponent(Host);
	fixture.detectChanges();
	const box = fixture.debugElement.children[0]?.componentInstance as AttachmentsBox;
	return {
		fixture,
		host: fixture.componentInstance,
		box,
		modals,
		start,
		element: fixture.nativeElement as HTMLElement,
	};
}

const FILES: AttachmentLink[] = [
	{ assetId: 'a1', name: 'bill.pdf', url: 'https://cdn/a1.pdf' } as AttachmentLink,
	{ assetId: 'a2', name: 'photo.jpg', url: null } as unknown as AttachmentLink,
];

describe('the files kept with a document', () => {
	it('links each file, names one without a link, and says when there are none', () => {
		const { fixture, host, element } = setup(null);
		expect(element.textContent).toContain('attachments_none');
		host.files.set(FILES);
		fixture.detectChanges();
		expect(element.querySelector('a[href="https://cdn/a1.pdf"]')?.textContent).toContain('bill.pdf');
		expect(element.textContent).toContain('photo.jpg');
		expect(element.querySelector('#eb_attach')).not.toBeNull();
		host.readOnly.set(true);
		fixture.detectChanges();
		expect(element.querySelector('#eb_attach')).toBeNull();
		expect(element.querySelector('.ri-close-line')).toBeNull();
	});

	it('adds files from the media library, never one twice, and takes one off', async () => {
		const { fixture, host, box, modals, start, element } = setup([
			{ assetId: 'a1', name: 'bill.pdf' },
			{ assetId: 'a3', name: 'receipt.png' },
		]);
		host.files.set(FILES);
		fixture.detectChanges();
		(element.querySelector('#eb_attach') as HTMLElement).click();
		await vi.waitFor(() => expect(host.changes).toHaveLength(1));
		expect(modals.open).toHaveBeenCalledWith(FmPicker, expect.objectContaining({ size: 'xl' }));
		expect(start).toHaveBeenCalledWith(expect.objectContaining({ accept: 'any', max: 20, already: 2 }));
		expect(host.changes[0]).toEqual([
			{ assetId: 'a1', name: 'bill.pdf' },
			{ assetId: 'a2', name: 'photo.jpg' },
			{ assetId: 'a3', name: 'receipt.png' },
		]);
		box.remove('a1');
		expect(host.changes[1]).toEqual([{ assetId: 'a2', name: 'photo.jpg' }]);
	});

	it('changes nothing when the picker is closed or nothing is picked', async () => {
		for (const picked of ['dismissed', [], null]) {
			const { host, box } = setup(picked);
			await box.add();
			expect(host.changes).toEqual([]);
		}
	});
});
