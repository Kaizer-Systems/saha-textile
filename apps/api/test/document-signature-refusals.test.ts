import { HttpException } from '@nestjs/common';
import { seedDocumentFormats } from '@saha-textile/core-domain';
import { describe, expect, it } from 'vitest';

import type { AuthenticatedPrincipal } from '../src/auth/session.guard';
import { DocumentSignaturesService } from '../src/documents/document-signatures.service';

/** Why a signature isn't saved or put on a format: the status, and the code the admin finds its words by. */

const admin = { userId: 'adm_owner', administrator: true } as AuthenticatedPrincipal;
const service = (update: () => Promise<unknown> = async () => null) =>
	new DocumentSignaturesService(
		{ findById: async () => null } as never,
		{
			findById: async (id: string) => seedDocumentFormats().find((format) => format.id === id) ?? null,
			update,
		} as never,
		{} as never,
		{ append: async () => undefined } as never,
		{} as never,
		{} as never,
		{} as never,
	);
const refusal = (step: Promise<unknown>) =>
	step.then(
		() => null,
		(error: unknown) => {
			if (!(error instanceof HttpException)) throw error;
			const { issues } = error.getResponse() as { issues: { code: string }[] };
			return [error.getStatus(), issues.map((issue) => issue.code)];
		},
	);
const use = (formatId: string, blockId = 'signature', signatureId: string | null = null, who = admin) =>
	refusal(service().use(formatId, { blockId, signatureId }, who));

describe('why a signature step is refused', () => {
	it('names what is in the way of putting one on a format', async () => {
		expect(await use('dfm_none')).toEqual([404, ['document_format_not_found']]);
		expect(await use('dfm_taxInvoice_standard', 'nothing')).toEqual([400, ['document_signature_no_place']]);
		expect(await use('dfm_taxInvoice_standard', 'signature', 'dsg_gone')).toEqual([
			404,
			['document_signature_not_found'],
		]);
		expect(await use('dfm_taxInvoice_standard')).toEqual([409, ['document_format_changed']]);
		expect(await use('dfm_taxInvoice_standard', 'signature', null, { ...admin, administrator: false })).toEqual([
			403,
			['document_signature_super_admin_only'],
		]);
		await expect(
			service(async () => ({ id: 'saved' })).use(
				'dfm_taxInvoice_standard',
				{ blockId: 'signature', signatureId: null },
				admin,
			),
		).resolves.toEqual({ id: 'saved' });
	});

	it('says that a file is no picture we can read', async () => {
		const upload = { png: Buffer.from('not a picture').toString('base64'), name: '', title: '' };
		expect(await refusal(service().save(upload, admin))).toEqual([400, ['document_signature_not_png']]);
	});
});
