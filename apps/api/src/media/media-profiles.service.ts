import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, NotFoundException, type OnModuleInit, Optional } from '@nestjs/common';
import type {
	AuditLog,
	MediaProfile,
	MediaProfileListItem,
	MediaProfileUpdate,
	MediaProfileWrite,
} from '@saha-textile/contracts';
import {
	type AuditLogRepository,
	type MediaProfileRepository,
	type ProfileRefusal,
	applyProfileUpdate,
	newProfile,
	profileDeleteRefusal,
	profileKeyFromName,
	reconcileBuiltInProfiles,
	type TransactionContext,
	type TransactionManagerPort,
} from '@saha-textile/core-domain';

import { codedRefusal, refuseOlderCopy } from '../common/coded-refusal';
import { StartupTasks } from '../infra/cluster/startup-tasks';
import { domainRefusal } from '../auth/domain-refusal';
import { AUDIT_LOG_REPOSITORY, MEDIA_PROFILE_REPOSITORY, TRANSACTION_MANAGER } from '../infra/tokens';
import { PHOTO_LIMIT_WORDS } from './media-refusal';
import { addingOnce } from '../common/once/adding-once';

/** English fallbacks; Settings › Image profiles names each refusal in its own words. */
const REFUSALS: Readonly<Record<ProfileRefusal, string>> = {
	built_in: 'A built-in profile cannot be deleted; switch it off instead',
	built_in_name: 'A built-in profile keeps its name',
	in_use: 'Photos use this profile; switch it off instead',
	keep_shape_fills: 'A profile that keeps the photo’s own shape has nothing to fill',
	fill_for_icons_only: 'Brand colour is for icon profiles only',
	too_large: `The upload limit cannot be more than ${PHOTO_LIMIT_WORDS.megabytes} MB`,
	unknown_family: 'Sizes are given for a size family the profile does not make',
};

/**
 * Image profiles (media build step 2, Settings › Image profiles F01–F03). The release migration adds the starting
 * profiles once; each start puts back a built-in profile that has gone missing, and never touches an admin's edits
 * or re-adds a profile an admin deleted. Edits apply to versions made afterwards; every change is audited.
 */
@Injectable()
export class MediaProfilesService implements OnModuleInit {
	private readonly logger = new Logger(MediaProfilesService.name);

	constructor(
		@Inject(MEDIA_PROFILE_REPOSITORY) private readonly profiles: MediaProfileRepository,
		@Inject(AUDIT_LOG_REPOSITORY) private readonly audit: Pick<AuditLogRepository, 'append'>,
		@Optional() @Inject(StartupTasks) private readonly startup: StartupTasks | null = null,
		/** Not optional where the app wires it. */
		@Inject(TRANSACTION_MANAGER) private readonly transactions: TransactionManagerPort | null = null,
	) {}

	/** The built-in profiles are put back at every start in every copy: the same result twice (safeTwice keyed). */
	onModuleInit(): void {
		this.startup?.register({
			name: 'media-image-profiles',
			safeTwice: 'keyed',
			run: () => this.reconcileProfilesAtStart(),
		});
	}

	async reconcileProfilesAtStart(): Promise<void> {
		if (process.env.SAHA_TEXTILE_DOCUMENTATION_BUILD === '1') return;
		try {
			const added = await reconcileBuiltInProfiles(this.profiles);
			if (added > 0) this.logger.log(`Built-in image profiles put back: ${added}`);
		} catch (error) {
			this.logger.warn(`Image profiles not checked (${(error as Error).message})`);
		}
	}

	async list(): Promise<MediaProfileListItem[]> {
		const [profiles, photos] = await Promise.all([this.profiles.list(), this.profiles.countPhotosByProfile()]);
		return profiles.map((profile) => ({ profile, photos: photos[profile.key] ?? 0 }));
	}

	async get(key: string): Promise<MediaProfileListItem> {
		const profile = await this.require(key);
		const photos = (await this.profiles.countPhotosByProfile())[key] ?? 0;
		return { profile, photos };
	}

	async create(actor: string, write: MediaProfileWrite): Promise<MediaProfile> {
		const taken = new Set((await this.profiles.list()).map((row) => row.key));
		const key = profileKeyFromName(write.name, taken);
		const made = newProfile(write, key);
		if ('refusal' in made) throw domainRefusal(made.refusal, REFUSALS[made.refusal]);
		const { profile } = made;
		return addingOnce(
			this.transactions,
			'imageProfile',
			async (context) => {
				const saved = await this.profiles.save(profile);
				await this.record(actor, 'media.profile.create', key, { name: profile.name }, context);
				return saved;
			},
			() => ({ id: key }),
		);
	}

	update(actor: string, key: string, write: MediaProfileUpdate): Promise<MediaProfile> {
		const { expectedUpdatedAt, ...update } = write;
		// The list's Status switch sends that one choice alone: nothing older goes back with it.
		const switched = Object.keys(update).every((field) => field === 'enabled');
		return this.step(async (context) => {
			const current = await this.require(key);
			if (!switched) refuseOlderCopy(expectedUpdatedAt, current.updatedAt ?? null);
			const result = applyProfileUpdate(current, update);
			if ('refusal' in result) throw domainRefusal(result.refusal, REFUSALS[result.refusal]);
			if (!result.changed) return current;
			const saved = await this.profiles.save(result.profile);
			const changed = {
				fields: Object.keys(update),
				version: result.profile.version,
				...(update.enabled !== undefined ? { enabled: update.enabled } : {}),
			};
			await this.record(actor, 'media.profile.update', key, changed, context);
			return saved;
		});
	}

	remove(actor: string, key: string): Promise<void> {
		return this.step(async (context) => {
			const profile = await this.require(key);
			const photos = (await this.profiles.countPhotosByProfile())[key] ?? 0;
			const refusal = profileDeleteRefusal(profile, photos);
			if (refusal) throw domainRefusal(refusal, REFUSALS[refusal]);
			await this.profiles.delete(key);
			await this.record(actor, 'media.profile.delete', key, { name: profile.name }, context);
		});
	}

	/** What is saved and its line in the edit log are one step. A service made by hand has no steps; the app wires them. */
	private step<T>(work: (context?: TransactionContext) => Promise<T>): Promise<T> {
		return this.transactions ? this.transactions.withTransaction(work) : work();
	}

	private async require(key: string): Promise<MediaProfile> {
		const profile = await this.profiles.findByKey(key);
		if (!profile)
			throw new NotFoundException(codedRefusal('image_profile_not_found', 'No such image profile', 'profile'));
		return profile;
	}

	private async record(
		actorId: string,
		action: string,
		entityId: string,
		metadata: Record<string, unknown>,
		context?: TransactionContext,
	) {
		const entry: AuditLog = {
			id: `audit_${randomUUID()}`,
			actorUserId: actorId,
			targetUserId: null,
			audience: 'admin',
			action,
			entityType: 'mediaProfile',
			entityId,
			severity: 'info',
			retentionTier: 'catalog_admin',
			diffs: [],
			metadata,
			requestId: null,
			ipHash: null,
			userAgentHash: null,
			createdAt: new Date().toISOString(),
		};
		await this.audit.append(entry, context);
	}
}
