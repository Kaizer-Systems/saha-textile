import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { describe, expect, it, vi } from 'vitest';

import { SavedSignatures } from './saved-signatures';

import type { DocumentSignatureView } from '@saha-textile/contracts';

/** Use a saved signature (payroll documents brief PD6, revision 6). */
describe('SavedSignatures', () => {
	const row = (id: string, usedOn: string[]): DocumentSignatureView => ({
		id,
		name: 'Moulik Patra',
		title: 'Proprietor',
		savedAt: '2026-12-02T06:00:00.000Z',
		savedBy: 'adm_owner',
		savedByName: 'Owner',
		usedOn,
		imageUrl: `https://signed/${id}`,
	});

	it('names the formats using each signature, and picks one', () => {
		TestBed.resetTestingModule();
		TestBed.configureTestingModule({
			providers: [
				{ provide: NgbActiveModal, useValue: { close: vi.fn(), dismiss: vi.fn() } },
				{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
			],
		});
		TestBed.overrideComponent(SavedSignatures, { set: { imports: [], template: '' } });
		const popup = TestBed.createComponent(SavedSignatures).componentInstance;
		popup.signatures.set([
			row('dsg_a', ['payslip:Saha Textile standard', 'taxInvoice:Compact: two']),
			row('dsg_b', []),
		]);
		expect(popup.usedOn(popup.signatures()[0] as DocumentSignatureView)).toBe(
			'docf_doc_payslip · Saha Textile standard, docf_doc_taxInvoice · Compact: two',
		);
		expect(popup.usedOn(popup.signatures()[1] as DocumentSignatureView)).toBe('docf_sig_on_none');
		expect(popup.day('2026-12-02T06:00:00.000Z')).toBe('2 December 2026');
		expect(popup.picked()).toBeNull();
		popup.chosen.set('dsg_b');
		expect(popup.picked()?.id).toBe('dsg_b');
	});
});
