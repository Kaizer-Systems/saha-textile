import { randomUUID } from 'node:crypto';

import {
	BadRequestException,
	ConflictException,
	ForbiddenException,
	Inject,
	Injectable,
	NotFoundException,
} from '@nestjs/common';
import {
	AuditLog,
	CompanyProfile,
	type CompanyProfileWrite,
	FEATURE_KEYS,
	type FeatureKey,
	type FeatureRow,
	FeatureSwitches,
	type GstRegistration,
	type GstRegistrationWrite,
	type ShopDetails,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type CompanyRepository,
	FEATURE_NEEDS,
	type ShopDetailsRepository,
	companyProblems,
	switchRefusals,
	termsProblems,
} from '@saha-textile/core-domain';

import { AccountsTemplatesService } from '../accounts-templates/accounts-templates.service';
import { AUDIT_LOG_REPOSITORY, COMPANY_REPOSITORY, SHOP_DETAILS_REPOSITORY } from '../infra/tokens';
import { accountsRefusal } from '../ledger/accounts-refusal';

const refuse = (codes: readonly string[]) =>
	new BadRequestException({
		message: String(codes[0]),
		issues: codes.map((code) => ({ path: [code], message: code, code })),
	});

/**
 * Settings › Company, Registrations and Features (accounts brief J, CT, G1–G2; owner-approved
 * 2026-11-23). Reading needs Settings access; saving needs company.edit. Until a profile is saved,
 * the page starts from Shop details (legal and trade name, GSTIN), so nothing is typed twice.
 */
@Injectable()
export class CompanyService {
	constructor(
		@Inject(COMPANY_REPOSITORY) private readonly repository: CompanyRepository,
		@Inject(SHOP_DETAILS_REPOSITORY) private readonly shop: ShopDetailsRepository,
		private readonly templates: AccountsTemplatesService,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
	) {}

	async profile(): Promise<CompanyProfile> {
		const saved = await this.repository.getProfile();
		if (saved) return saved;
		const shop: ShopDetails | null = await this.shop.get();
		return CompanyProfile.parse({
			legalName: shop?.legalName ?? '',
			tradeName: shop?.tradeName ?? '',
			pan: shop?.gstin ? shop.gstin.slice(2, 12) : null,
		});
	}

	async saveProfile(
		write: CompanyProfileWrite,
		actorId: string | null,
		canEdit: boolean,
		expectedUpdatedAt: string | null,
	): Promise<CompanyProfile> {
		if (!canEdit) throw new ForbiddenException('company_edit_needed');
		const next = CompanyProfile.parse({
			...write,
			revision: write.revision + 1,
			updatedAt: new Date().toISOString(),
			updatedBy: actorId,
		});
		// AT-D3: once the books are installed, the kind changes only through Convert.
		const kindBefore = (await this.repository.getProfile())?.kind ?? 'proprietorship';
		if (kindBefore !== next.kind && (await this.templates.booksSetUp()))
			throw new ConflictException(accountsRefusal('kind_locked_books_exist'));
		const problems = companyProblems(next);
		if (problems.length) throw refuse(problems);
		const before = await this.repository.getProfile();
		await this.repository.saveProfile(next, expectedUpdatedAt);
		// F1: the company's own record keeps an edit log, as the books do (8 years).
		await this.logChanges('company.profile.save', 'companyProfile', 'profile', before, next, actorId);
		return next;
	}

	registrations(): Promise<GstRegistration[]> {
		return this.repository.listRegistrations();
	}

	async saveRegistration(
		id: string | null,
		write: GstRegistrationWrite,
		canEdit: boolean,
		newId: () => string,
		actorId: string | null = null,
	): Promise<GstRegistration> {
		if (!canEdit) throw new ForbiddenException('company_edit_needed');
		const stateCode = write.gstin.slice(0, 2);
		const problems = termsProblems(write.terms, stateCode);
		if (problems.length) throw refuse(problems);
		const now = new Date().toISOString();
		const existing = id
			? await this.repository.getRegistration(id)
			: await this.repository.findRegistrationByGstin(write.gstin);
		if (id && !existing) throw new NotFoundException('gst_registration_not_found');
		if (!id && existing) throw refuse(['gstin_already_registered']);
		const terms = existing
			? [write.terms, ...existing.terms.filter((terms) => terms.from !== write.terms.from)]
			: [write.terms];
		const next: GstRegistration = {
			id: existing?.id ?? newId(),
			gstin: write.gstin,
			stateCode,
			legalName: write.legalName,
			tradeName: write.tradeName,
			terms: terms.sort((a, b) => (a.from < b.from ? 1 : -1)),
			active: write.active,
			// Decision 7: the LUT is sent only while export is on; left out, the registration keeps the one it has.
			...(write.lut !== undefined
				? { lut: write.lut }
				: existing?.lut !== undefined
					? { lut: existing.lut }
					: {}),
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
		};
		await this.repository.saveRegistration(next, existing?.updatedAt ?? null);
		await this.logChanges('company.registration.save', 'gstRegistration', next.id, existing, next, actorId);
		return next;
	}

	/** F1: one edit log row for a save that changed anything, each changed field with before and after. */
	private async logChanges<T extends object>(
		action: string,
		entityType: string,
		entityId: string,
		before: T | null,
		after: T,
		actorId: string | null,
	): Promise<void> {
		const skip = new Set(['revision', 'updatedAt', 'updatedBy', 'createdAt']);
		const was = (before ?? {}) as Record<string, unknown>;
		const now = after as Record<string, unknown>;
		const diffs = [...new Set([...Object.keys(was), ...Object.keys(now)])]
			.filter((field) => !skip.has(field) && JSON.stringify(was[field]) !== JSON.stringify(now[field]))
			.map((field) => ({ field, before: was[field], after: now[field] }));
		if (!diffs.length) return;
		await this.audit.append(
			AuditLog.parse({
				id: `aud_${randomUUID()}`,
				actorUserId: actorId,
				audience: 'admin',
				action,
				entityType,
				entityId,
				retentionTier: 'books',
				diffs,
				createdAt: new Date().toISOString(),
			}),
		);
	}

	/** Each switch with how many records use it; counts come from the areas as they are built. */
	async features(
		inUse: Partial<Record<FeatureKey, number>> = {},
	): Promise<{ rows: FeatureRow[]; updatedAt: string | null }> {
		const saved = (await this.repository.getFeatures()) ?? FeatureSwitches.parse({});
		return {
			rows: FEATURE_KEYS.map((key) => ({
				key,
				on: saved.on[key] ?? false,
				inUse: inUse[key] ?? 0,
				needs: [...(FEATURE_NEEDS[key] ?? [])],
			})),
			updatedAt: saved.updatedAt,
		};
	}

	async saveFeatures(
		next: Partial<Record<FeatureKey, boolean>>,
		actorId: string | null,
		canEdit: boolean,
		expectedUpdatedAt: string | null,
		inUse: Partial<Record<FeatureKey, number>> = {},
	): Promise<FeatureSwitches> {
		if (!canEdit) throw new ForbiddenException('company_edit_needed');
		const saved = (await this.repository.getFeatures()) ?? FeatureSwitches.parse({});
		const refusals = switchRefusals(next, saved.on, inUse);
		if (refusals.length) throw refuse(refusals.map((refusal) => `feature_${refusal.reason}:${refusal.key}`));
		const features = FeatureSwitches.parse({
			on: { ...saved.on, ...next },
			revision: saved.revision + 1,
			updatedAt: new Date().toISOString(),
			updatedBy: actorId,
		});
		await this.repository.saveFeatures(features, expectedUpdatedAt);
		// The switch's edit log (wallet brief W24): who turned what from what to what, kept with the books.
		const was = (key: FeatureKey) => saved.on[key] ?? false;
		const now = (key: FeatureKey) => features.on[key] ?? false;
		const diffs = FEATURE_KEYS.filter((key) => was(key) !== now(key)).map((key) => ({
			field: key,
			before: was(key),
			after: now(key),
		}));
		if (diffs.length)
			await this.audit.append(
				AuditLog.parse({
					id: `aud_${randomUUID()}`,
					actorUserId: actorId,
					audience: 'admin',
					action: 'company.features.save',
					entityType: 'featureSwitches',
					entityId: 'features',
					retentionTier: 'books',
					diffs,
					createdAt: features.updatedAt,
				}),
			);
		return features;
	}
}
