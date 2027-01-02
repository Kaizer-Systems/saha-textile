import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
	Optional,
} from '@nestjs/common';
import {
	DocumentSignature,
	type DocumentBlock,
	type DocumentFormat,
	type DocumentSignatureList,
	type DocumentSignatureUpload,
	type DocumentSignatureUse,
	type DocumentSignatureView,
} from '@saha-textile/contracts';
import {
	DOCUMENT_SPECS,
	SIGNATORY_FIELDS,
	signatureAt,
	signatureRefusal,
	type AdminUserRepository,
	type AdminUserRoleAssignmentRepository,
	type AuditLogRepository,
	type DocumentFormatRepository,
	type DocumentSignatureRepository,
	type RoleRepository,
	type StoragePort,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';
import { randomUUID } from 'node:crypto';

import { AccessService } from '../access/access.service';
import type { AuthenticatedPrincipal } from '../auth/session.guard';
import { accountsRefusal } from '../ledger/accounts-refusal';
import { STEPS_BY_HAND } from '../infra/steps-by-hand';
import {
	ADMIN_USER_REPOSITORY,
	ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY,
	AUDIT_LOG_REPOSITORY,
	DOCUMENT_FORMAT_REPOSITORY,
	DOCUMENT_SIGNATURE_REPOSITORY,
	ROLE_REPOSITORY,
	STORAGE_PORT,
	TRANSACTION_MANAGER,
} from '../infra/tokens';
import { addingOnce, onceId } from '../common/once/adding-once';
import { stillThere } from '../common/once/still-there';

/** So many signatures' pictures stay in memory, the ones read last: the shop has a handful. Another is read again when a print needs it. */
const MOST_IMAGES = 20;

/** Where a saved signature's file lives: private storage, never a public address like product photos. */
export const signatureKey = (id: string) => `document-signatures/${id}.png`;

const signed = (block: DocumentBlock) => block.fields.some((field) => SIGNATORY_FIELDS.includes(field));

/**
 * PD6 (payroll documents brief, revisions 5–6, approved 2 Dec 2026): signatures saved for document formats. Only a
 * super admin saves one, stamps it on a format or takes it off (PD-D7), and each of those goes in the audit log. A
 * format points at a saved file; the file is never copied, and a document prints the one it was issued with.
 */
@Injectable()
export class DocumentSignaturesService {
	/** Saved files never change, so a print reads each once, as long as it is among the last ones. */
	private readonly images = new Map<string, string>();

	constructor(
		@Inject(DOCUMENT_SIGNATURE_REPOSITORY) private readonly signatures: DocumentSignatureRepository,
		@Inject(DOCUMENT_FORMAT_REPOSITORY)
		private readonly formats: Pick<DocumentFormatRepository, 'list' | 'findById' | 'update'>,
		@Inject(STORAGE_PORT)
		private readonly storage: Pick<StoragePort, 'upload' | 'download' | 'createSignedDownloadUrl'>,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Inject(ROLE_REPOSITORY) private readonly roles: Pick<RoleRepository, 'findByKey'>,
		@Inject(ADMIN_USER_ROLE_ASSIGNMENT_REPOSITORY)
		private readonly assignments: Pick<AdminUserRoleAssignmentRepository, 'findActive'>,
		@Inject(ADMIN_USER_REPOSITORY) private readonly admins: Pick<AdminUserRepository, 'findById'>,
		// The one answer to "is this person an Administrator" (the role on an active account); without it, as in a
		// unit test built by hand, nobody is.
		@Optional()
		@Inject(AccessService)
		private readonly access: Pick<AccessService, 'isAdministrator'> | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort = STEPS_BY_HAND,
	) {}

	/** A super admin holds the active Administrator role (never the coarse session role). */
	async mayChange(principal: AuthenticatedPrincipal | undefined): Promise<boolean> {
		if (!principal) return false;
		// The session guard works it out for every admin request; a caller that holds only an id asks the one resolver.
		if (principal.administrator !== undefined) return principal.administrator;
		return this.access ? this.access.isAdministrator(principal.userId) : false;
	}

	/** "Use a saved signature": every one, newest first, with the formats using it and an address to show it. */
	async list(principal: AuthenticatedPrincipal | undefined): Promise<DocumentSignatureList> {
		const [all, formats, mayChange] = await Promise.all([
			this.signatures.list(),
			this.formats.list(),
			this.mayChange(principal),
		]);
		return { signatures: await Promise.all(all.map((row) => this.view(row, formats))), mayChange };
	}

	/** Saves the picker's cut (a 900 × 300 PNG); only the cut ever reaches the server. */
	async save(
		body: DocumentSignatureUpload,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<DocumentSignatureView> {
		const by = await this.superAdmin(principal);
		const bytes = Uint8Array.from(Buffer.from(body.png, 'base64'));
		const refusal = signatureRefusal(bytes);
		if (refusal) throw new BadRequestException(accountsRefusal(`document_signature_${refusal}`));
		// The same save has the same id each time it is tried, so its file is written again and never a second one.
		const id = `dsg_${onceId('documentSignature')}`;
		await this.storage.upload({
			key: signatureKey(id),
			body: bytes,
			contentType: 'image/png',
			visibility: 'private',
			cacheControl: 'private, max-age=31536000, immutable',
		});
		const user = await this.admins.findById(by).catch(() => null);
		const signature = DocumentSignature.parse({
			id,
			name: body.name,
			title: body.title,
			savedAt: new Date().toISOString(),
			savedBy: by,
			savedByName: user?.displayName || user?.email || '',
		});
		// The file is there before its record, so no signature ever points at a file that isn't.
		const { name, title } = body;
		await addingOnce(
			this.transactions,
			'documentSignature',
			async (context) => {
				await this.signatures.create(signature);
				await this.log(context, by, 'document_format.signature.save', id, { name, title });
			},
			() => ({ id }),
		);
		return this.view(signature, []);
	}

	/** A signature that was saved, as it is now, for a super admin: the second answer to the save that added it. */
	async saved(id: string, principal: AuthenticatedPrincipal | undefined): Promise<DocumentSignatureView> {
		await this.superAdmin(principal);
		const [row, formats] = await Promise.all([this.signatures.findById(id), this.formats.list()]);
		return this.view(stillThere(row), formats);
	}

	/** Stamps a saved signature on a format's signature block, or takes it off; the block keeps when each began. */
	async use(
		formatId: string,
		body: DocumentSignatureUse,
		principal: AuthenticatedPrincipal | undefined,
	): Promise<DocumentFormat> {
		const by = await this.superAdmin(principal);
		const format = await this.formats.findById(formatId);
		if (!format) throw new NotFoundException(accountsRefusal('document_format_not_found'));
		const block = format.blocks.find((item) => item.id === body.blockId && item.type === 'signature');
		const spec = DOCUMENT_SPECS[format.doc].blocks.find((item) => item.type === 'signature');
		if (!block || !spec?.fields.some((field) => SIGNATORY_FIELDS.includes(field)))
			throw new BadRequestException(accountsRefusal('document_signature_no_place'));
		if (body.signatureId && !(await this.signatures.findById(body.signatureId)))
			throw new NotFoundException(accountsRefusal('document_signature_not_found'));
		const from = new Date().toISOString();
		const blocks = format.blocks.map((item) =>
			item === block
				? {
						...item,
						signatureId: body.signatureId,
						signatureHistory: [...(item.signatureHistory ?? []), { id: body.signatureId, from }],
					}
				: item,
		);
		const action = body.signatureId ? 'document_format.signature.use' : 'document_format.signature.remove';
		return this.transactions.withTransaction(async (context) => {
			const saved = await this.formats.update({ ...format, blocks, updatedBy: by }, format.version, context);
			if (!saved) throw new ConflictException(accountsRefusal('document_format_changed'));
			await this.log(context, by, action, format.id, {
				doc: format.doc,
				format: format.name,
				blockId: body.blockId,
				signatureId: body.signatureId,
			});
			return saved;
		});
	}

	/**
	 * The signature a document prints with, as a data: address: the one its format had when it was issued, else the
	 * format's now. None (or a file that can't be read) prints a blank line to sign by hand.
	 */
	async imageFor(
		blocks: readonly DocumentBlock[],
		issuedAt?: string,
		own: string | null = null,
	): Promise<string | null> {
		const block = blocks.find((item) => item.type === 'signature' && !item.hidden);
		// Locations brief §9b: a location that signs its own documents stamps its saved signature on a signed format.
		const id = block && signed(block) ? (own ?? signatureAt(block, issuedAt)) : null;
		if (!id) return null;
		const known = this.images.get(id);
		if (known) return known;
		try {
			const src = `data:image/png;base64,${Buffer.from(await this.storage.download(signatureKey(id))).toString('base64')}`;
			this.images.set(id, src);
			if (this.images.size > MOST_IMAGES) this.images.delete(this.images.keys().next().value as string);
			return src;
		} catch {
			return null;
		}
	}

	private async view(row: DocumentSignature, formats: readonly DocumentFormat[]): Promise<DocumentSignatureView> {
		const usedOn = formats
			.filter((format) => format.blocks.some((item) => item.type === 'signature' && item.signatureId === row.id))
			.map((format) => `${format.doc}:${format.name}`);
		const imageUrl = await this.storage.createSignedDownloadUrl({
			key: signatureKey(row.id),
			expiresInSeconds: 600,
		});
		return { ...row, usedOn, imageUrl };
	}

	private async superAdmin(principal: AuthenticatedPrincipal | undefined): Promise<string> {
		if (!principal || !(await this.mayChange(principal)))
			throw new ForbiddenException(accountsRefusal('document_signature_super_admin_only'));
		return principal.userId;
	}

	/** The save's line in the edit log, in the save's own step. */
	private async log(
		context: TransactionContext,
		by: string,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
	): Promise<void> {
		await this.audit.append(
			{
				id: `aud_${randomUUID()}`,
				actorUserId: by,
				targetUserId: null,
				audience: 'admin',
				action,
				entityType: 'document_format',
				entityId,
				severity: 'info',
				retentionTier: 'books',
				diffs: [],
				metadata,
				requestId: null,
				ipHash: null,
				createdAt: new Date().toISOString(),
			} as never,
			context,
		);
	}
}
