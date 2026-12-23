import { TestBed } from '@angular/core/testing';

import { TranslocoService } from '@jsverse/transloco';
import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { QueryClient } from '@tanstack/angular-query-experimental';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';

import { DocumentFormatService } from '@data-access/services/document-format.service';
import { NotificationService } from '@data-access/services/notification.service';

import { SignaturePanel } from './signature-panel';

import type { DocumentBlock, DocumentBlockSpec, DocumentSignatureList } from '@saha-textile/contracts';

const h = vi.hoisted(() => ({ data: undefined as unknown, queryFns: [] as Array<() => unknown> }));
vi.mock('@tanstack/angular-query-experimental', async (original) => {
	const actual = await original<typeof import('@tanstack/angular-query-experimental')>();
	return {
		...actual,
		injectQuery: (options: () => { queryFn: () => unknown }) => {
			h.queryFns.push(() => options().queryFn());
			return { data: () => h.data };
		},
	};
});

const block = (fields: string[], extra: Partial<DocumentBlock> = {}): DocumentBlock =>
	({
		id: 'signature',
		type: 'signature',
		hidden: false,
		fields,
		heading: '',
		text: '',
		sizes: {},
		...extra,
	}) as DocumentBlock;
const spec = (fields: string[], locked: string[] = []): DocumentBlockSpec =>
	({ type: 'signature', fields, lockedFields: locked, required: false }) as DocumentBlockSpec;
const LIST: DocumentSignatureList = {
	mayChange: true,
	signatures: [
		{
			id: 'dsg_a',
			name: 'Moulik Patra',
			title: 'Proprietor',
			savedAt: '2026-12-02T06:00:00.000Z',
			savedBy: 'adm_owner',
			savedByName: '',
			usedOn: [],
			imageUrl: 'https://signed/a',
		},
	],
};

function render(
	options: {
		block?: DocumentBlock;
		spec?: DocumentBlockSpec;
		result?: unknown;
		fail?: boolean;
		seller?: string;
	} = {},
) {
	const service = {
		signatures: vi.fn(() => of(LIST)),
		saveSignature: vi.fn(() =>
			options.fail ? throwError(() => new Error('down')) : of({ ...LIST.signatures[0], id: 'dsg_new' }),
		),
		useSignature: vi.fn(() =>
			options.fail ? throwError(() => new Error('down')) : of({ id: 'dfm_1', version: 3, blocks: [] }),
		),
	};
	const opened: Array<{ instance: Record<string, unknown> }> = [];
	const modals = {
		open: vi.fn(() => {
			const instance = { begin: vi.fn(), signatures: { set: vi.fn() } };
			opened.push({ instance });
			return {
				componentInstance: instance,
				result:
					options.result === undefined
						? Promise.reject(new Error('dismissed'))
						: Promise.resolve(options.result),
			};
		}),
	};
	const notifier = { showError: vi.fn() };
	const queryClient = { invalidateQueries: vi.fn(async () => undefined) };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: DocumentFormatService, useValue: service },
			{ provide: NgbModal, useValue: modals },
			{ provide: NotificationService, useValue: notifier },
			{ provide: QueryClient, useValue: queryClient },
			{ provide: TranslocoService, useValue: { translate: (key: string) => key } },
		],
	});
	TestBed.overrideComponent(SignaturePanel, { set: { imports: [], template: '' } });
	const fixture = TestBed.createComponent(SignaturePanel);
	fixture.componentRef.setInput(
		'block',
		options.block ??
			block(['signatory', 'computerMade'], {
				signatoryName: 'Moulik Patra',
				signatoryTitle: 'Proprietor',
				signatureId: 'dsg_a',
			}),
	);
	fixture.componentRef.setInput('spec', options.spec ?? spec(['computerMade', 'signatory']));
	fixture.componentRef.setInput('doc', 'payslip');
	fixture.componentRef.setInput('formatId', 'dfm_1');
	fixture.componentRef.setInput('sellerName', options.seller ?? '');
	const panel = fixture.componentInstance;
	const changed: Array<Partial<DocumentBlock>> = [];
	const stamped: unknown[] = [];
	panel.changed.subscribe((part) => changed.push(part));
	panel.stamped.subscribe((format) => stamped.push(format));
	return { panel, service, modals, notifier, queryClient, changed, stamped, opened, fixture };
}

const picked = (file: File | null) =>
	({ target: { files: file ? [file] : [], value: 'C:\\scan.jpg' } }) as unknown as Event;

describe('the signature block’s settings (PD6)', () => {
	it('reads the document’s signatory place, the switch, the saved signature and who may change it', () => {
		h.data = LIST;
		const { panel } = render();
		expect([panel.place(), panel.signed(), panel.lockedSigned(), panel.lineOn(), panel.mayChange()]).toEqual([
			'signatory',
			true,
			false,
			true,
			true,
		]);
		expect(panel.current()?.id).toBe('dsg_a');
		// The saved signatures come from the API.
		void h.queryFns.at(-1)?.();
		expect(panel.otherFields()).toEqual([]);
		h.data = undefined;
		const hand = render({ block: block(['packedBy', 'computerMade']), spec: spec(['packedBy', 'computerMade']) });
		expect([
			hand.panel.place(),
			hand.panel.signed(),
			hand.panel.lockedSigned(),
			hand.panel.mayChange(),
			hand.panel.current(),
		]).toEqual([null, false, false, false, null]);
		expect(hand.panel.otherFields()).toEqual(['packedBy']);
		const law = render({
			spec: spec(['declaration', 'signature', 'computerMade'], ['signature']),
			block: block(['declaration', 'signature']),
		});
		expect([law.panel.place(), law.panel.lockedSigned(), law.panel.lineOn()]).toEqual(['signature', true, false]);
	});

	it('ticks fields in the document’s order, never a locked one, and switches the signature on and off', () => {
		const { panel, changed } = render({ block: block(['computerMade']) });
		panel.setSigned(true);
		panel.tick('computerMade', false);
		expect(changed).toEqual([{ fields: ['computerMade', 'signatory'] }, { fields: [] }]);
		const law = render({ spec: spec(['signature', 'computerMade'], ['signature']), block: block(['signature']) });
		law.panel.setSigned(false);
		expect(law.changed).toEqual([]);
		expect(law.panel.has('signature')).toBe(true);
		const hand = render({ block: block(['packedBy']), spec: spec(['packedBy', 'computerMade']) });
		hand.panel.setSigned(true);
		expect(hand.changed).toEqual([]);
	});

	it('sends the signatory, the line’s words and the size only when they change', () => {
		const { panel, changed } = render();
		panel.set('signatoryName', 'Moulik Patra');
		panel.set('signatoryName', 'M. Patra');
		panel.set('computerMadeText', '');
		panel.set('computerMadeText', 'Made by our system.');
		panel.setSize('large');
		expect(changed).toEqual([
			{ signatoryName: 'M. Patra' },
			{ computerMadeText: 'Made by our system.' },
			{ signatureSize: 'large' },
		]);
	});

	it('uploads only the confirmed cut, saves it and stamps it', async () => {
		const { panel, service, modals, stamped, opened, queryClient } = render({
			result: { png: 'QUJD' },
			seller: 'K.R. Marketing',
			spec: spec(['signature', 'computerMade']),
			block: block(['signature'], { signatoryName: 'Moulik Patra' }),
		});
		const event = picked(new File(['x'], 'scan.jpg'));
		await panel.upload(event);
		expect((event.target as HTMLInputElement).value).toBe('');
		expect(modals.open).toHaveBeenCalled();
		expect(opened[0]?.instance['begin']).toHaveBeenCalledWith(
			expect.objectContaining({ forLine: 'For K.R. Marketing', who: 'Moulik Patra' }),
		);
		expect(service.saveSignature).toHaveBeenCalledWith({ png: 'QUJD', name: 'Moulik Patra', title: '' });
		expect(service.useSignature).toHaveBeenCalledWith('dfm_1', { blockId: 'signature', signatureId: 'dsg_new' });
		expect(queryClient.invalidateQueries).toHaveBeenCalled();
		expect(stamped).toHaveLength(1);
	});

	it('does nothing without a file or when the picker is closed, and says when saving fails', async () => {
		const none = render({ result: { png: 'x' } });
		await none.panel.upload(picked(null));
		expect(none.modals.open).not.toHaveBeenCalled();
		const closed = render({ block: block(['signatory']) });
		await closed.panel.upload(picked(new File(['x'], 'scan.jpg')));
		expect(closed.opened[0]?.instance['begin']).toHaveBeenCalledWith(
			expect.objectContaining({ forLine: '', who: '' }),
		);
		expect(closed.service.saveSignature).not.toHaveBeenCalled();
		const failing = render({ result: { png: 'x' }, fail: true, block: block(['signatory']) });
		await failing.panel.upload(picked(new File(['x'], 'scan.jpg')));
		expect(failing.notifier.showError).toHaveBeenCalledWith('docf_sig_failed');
	});

	it('uses a saved signature, filling in its name and designation, and removes one', async () => {
		h.data = LIST;
		const used = render({ result: LIST.signatures[0] });
		await used.panel.useSaved();
		expect(used.opened[0]?.instance['signatures']).toEqual({ set: expect.any(Function) });
		expect(used.service.useSignature).toHaveBeenCalledWith('dfm_1', { blockId: 'signature', signatureId: 'dsg_a' });
		expect(used.changed).toEqual([{ signatoryName: 'Moulik Patra', signatoryTitle: 'Proprietor' }]);
		await used.panel.remove();
		expect(used.service.useSignature).toHaveBeenLastCalledWith('dfm_1', {
			blockId: 'signature',
			signatureId: null,
		});
		h.data = undefined;
		const closed = render();
		await closed.panel.useSaved();
		expect(closed.service.useSignature).not.toHaveBeenCalled();
		const failing = render({ result: LIST.signatures[0], fail: true });
		await failing.panel.useSaved();
		await failing.panel.remove();
		expect(failing.notifier.showError).toHaveBeenCalledTimes(2);
	});
});
