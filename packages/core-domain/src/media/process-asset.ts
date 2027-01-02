import type {
	ImageDerivative,
	MediaAsset,
	MediaProfile,
	MediaRoleDefinition,
	MediaVersion,
	MediaWarning,
} from '@saha-textile/contracts';

import { PHOTO_FORMATS } from '../catalog/media-files';
import type { EmailPictureRepository } from '../ports/email-picture.repository';
import type { ImageCodecPort, ImageProbe, RenderedImage } from '../ports/image-codec.port';
import { ImageDecodeError } from '../ports/image-codec.port';
import type { MediaJobQueuePort } from '../ports/media-job-queue.port';
import type { MediaAssetChange, MediaCutRepository, MediaAssetRepository } from '../ports/media.repository';
import type { MediaProfileRepository } from '../ports/media-profile.repository';
import type { MediaRoleRepository } from '../ports/media-role.repository';
import { inOneStep, type OneStepDeps } from '../ports/one-step';
import type { StoragePort } from '../ports/storage.port';
import { planDerivatives } from './derivative-plan';
import { emailPicturesLeaving } from './email-pictures';
import { deleteKeptDue, keptNow } from './kept-files';
import { IMMUTABLE_CACHE_CONTROL, checkCaps, checkIngest, maxPhotoBytes } from './policy';
import { PER_PHOTO_ROLES, assignExistingVersions } from './profiles';
import { derivativeStorageKey, isEmailPictureKey, versionStorageKey } from './storage-keys';
import { originalToOpen } from './stored-photo';
import { checkProfileMinSize, checkVersionRequest, planVersion } from './version-plan';

export interface ProcessMediaAssetDeps extends OneStepDeps {
	assets: MediaAssetRepository;
	roles: MediaRoleRepository;
	storage: StoragePort;
	codec: ImageCodecPort;
	queue: MediaJobQueuePort;
	now: () => Date;
	/** The Brand Kit logo's bytes for link-preview strips; null (or absent) when the shop has none. */
	brandLogo?: () => Promise<Uint8Array | null>;
	/** Image profiles, so each version records the profile settings it was made under (absent: version 1). */
	profiles?: Pick<MediaProfileRepository, 'list'>;
	/** The Brand Kit colour (`#rrggbb`) for an icon's Brand colour fill; null when there is none. */
	brandColour?: () => Promise<string | null>;
	/** Email pictures a Replace or a new name leaves behind are recorded for Clean up, never deleted (R6-1). */
	emailPictures?: Pick<EmailPictureRepository, 'keep'>;
	/** A photo's swatch cuts (brief P11): a Replace with a new original has each one cut again. */
	cuts?: Pick<MediaCutRepository, 'findCutsOf'>;
	/** What went wrong without ending the job, for the worker's log: a photo by its id, never by its address or name. */
	warn?: (message: string) => void;
}

/** The photo had its pictures before this run: they are made again, or a version is added. */
export const wasReady = (asset: Pick<MediaAsset, 'processing' | 'derivatives'>): boolean =>
	asset.processing.processedAt !== null || asset.derivatives.length > 0;

/** Whether a photo's sizes can be made again: a photo over a limit that came later keeps the ones it has. */
export const canBeMadeAgain = (
	asset: Pick<MediaAsset, 'originalFormat' | 'originalByteSize' | 'width' | 'height'>,
): boolean =>
	!checkCaps({
		contentType: asset.originalFormat,
		byteSize: asset.originalByteSize,
		width: asset.width ?? 0,
		height: asset.height ?? 0,
	});

/**
 * Writes one picture file. It stands on the photo's list of files to delete first (`aboutToWrite`), until the photo shows
 * it: a worker may stop after any of them, and by the next try the photo may have another web file name.
 */
const writePicture = async (
	deps: ProcessMediaAssetDeps,
	asset: MediaAsset,
	storageKey: string,
	rendered: RenderedImage,
	contentType: ImageDerivative['format'],
): Promise<void> => {
	const { bytes } = rendered;
	await deps.assets.aboutToWrite(asset.id, { key: storageKey, bytes: bytes.byteLength }, deps.now().toISOString());
	await deps.storage.upload({
		key: storageKey,
		body: bytes,
		contentType,
		visibility: asset.visibility,
		cacheControl: IMMUTABLE_CACHE_CONTROL,
	});
};

export type ProcessOutcome =
	| { status: 'ready'; rendered: number; skipped: number }
	| { status: 'rejected'; reason: string }
	| { status: 'not_claimed' };

/**
 * The worker's job body: turn an uploaded original into every derivative its purpose needs.
 *
 * Steps: claim the asset (a duplicate job finds it held and stops) → check the original's real
 * length → download it → check its first bytes, before anything unpacks it → DECODE it, which
 * is the real trust boundary (a renamed MP4 or a PDF fails here and its object is deleted) →
 * re-check the ingest policy against the decoded size → compute the placeholder → render the
 * plan → write each file under its content-hashed key → record the result. Files the new set no longer contains are put on
 * the photo's list of files to delete in that same write, then deleted and purged through a queued job, never inline: after
 * a stop the daily sweep finds them there. Review photos then drop their original (named exception to "retain original").
 *
 * A thrown error leaves the asset `failed` and propagates, so the queue retries it.
 */
export const processMediaAsset = async (
	deps: ProcessMediaAssetDeps,
	input: { assetId: string; reprocess: boolean },
): Promise<ProcessOutcome> => {
	const asset = await deps.assets.claimForProcessing(input.assetId, { allowReady: input.reprocess });
	if (!asset) return { status: 'not_claimed' };
	const versioned = (asset.versions?.length ?? 0) > 0;

	try {
		const originalKey = asset.originalStorageKey;
		if (!originalKey && versioned) return await makeVersions(deps, asset, null, null);
		if (!originalKey) {
			return await settle(
				deps,
				asset,
				{ status: 'ready', rendered: 0, skipped: 0 },
				{ derivatives: asset.derivatives, warnings: [] },
			);
		}

		const original = await originalToOpen(deps.storage, {
			key: originalKey,
			contentType: asset.originalFormat,
			limit: maxPhotoBytes(asset.purpose),
			said: wasReady(asset) ? 0 : asset.originalByteSize,
		});
		if ('refused' in original) return await reject(deps, asset, originalKey, original.refused);
		const { bytes } = original;
		let probe;
		try {
			probe = await deps.codec.probe(bytes);
		} catch (error) {
			if (error instanceof ImageDecodeError) return await reject(deps, asset, originalKey, 'not_an_image');
			throw error;
		}
		if (probe.format !== PHOTO_FORMATS[asset.originalFormat]) {
			return await reject(deps, asset, originalKey, 'content_does_not_match_declared_type');
		}
		if (versioned) {
			const caps = checkCaps({
				contentType: asset.originalFormat,
				byteSize: bytes.byteLength,
				width: probe.width,
				height: probe.height,
			});
			if (caps) return await reject(deps, asset, originalKey, caps.code);
			return await makeVersions(deps, asset, bytes, probe);
		}

		const ingest = checkIngest({
			purpose: asset.purpose,
			contentType: asset.originalFormat,
			byteSize: bytes.byteLength,
			width: probe.width,
			height: probe.height,
		});
		if (ingest.refusal) return await reject(deps, asset, originalKey, ingest.refusal.code);

		const placeholder = await deps.codec.placeholder(bytes);
		const plan = planDerivatives({
			asset,
			source: { width: probe.width, height: probe.height },
			roles: await deps.roles.list(),
			servesAsPrimary: asset.servesAsPrimary,
		});

		const derivatives: ImageDerivative[] = [];
		let logo: Promise<Uint8Array | null> | null = null;
		for (const planned of plan.derivatives) {
			// Read once per job, and only when a strip is wanted. A missing logo leaves the card plain.
			const stripLogo = planned.brandStrip ? await (logo ??= deps.brandLogo?.() ?? Promise.resolve(null)) : null;
			const rendered = await deps.codec.render(bytes, stripLogo ? { ...planned.spec, stripLogo } : planned.spec);
			const storageKey = derivativeStorageKey({
				assetId: asset.id,
				slug: asset.slug,
				role: planned.role,
				width: planned.spec.width,
				sha256: rendered.sha256,
				format: planned.spec.format,
			});
			await writePicture(deps, asset, storageKey, rendered, planned.spec.format);
			derivatives.push({
				role: planned.role,
				storageKey,
				width: rendered.width,
				height: rendered.height,
				byteSize: rendered.bytes.byteLength,
				format: planned.spec.format,
				roleVersion: planned.roleVersion,
			});
		}

		const warnings: MediaWarning[] = [...ingest.warnings];
		if (plan.letterboxed) warnings.push('letterboxed');
		if (plan.skipped.length > 0) warnings.push('role_width_skipped');

		const facts = {
			width: probe.width,
			height: probe.height,
			dominantColor: placeholder.dominantColor,
			thumbHash: placeholder.thumbHash,
			warnings,
		};
		// Until the worker makes versions by profile and fill (media step 2b), each file is named under the
		// version the purpose-based plan made, exactly as the migration names older photos'.
		const now = deps.now().toISOString();
		const profileVersions = new Map((await deps.profiles?.list())?.map((entry) => [entry.key, entry.version]));
		const named = assignExistingVersions({ ...asset, ...facts, derivatives, versions: [] }, now, profileVersions);
		// This path runs only for a photo without versions (`versioned` is false), so every version named is new.
		const versions = named.versions.map((version) => ({ ...version, createdAt: now }));
		return await settle(
			deps,
			asset,
			{ status: 'ready', rendered: derivatives.length, skipped: plan.skipped.length },
			{ ...facts, versions, derivatives: named.derivatives },
		);
	} catch (error) {
		await deps.assets.change(asset.id, {
			processing: {
				state: 'failed',
				error: error instanceof Error ? error.message.slice(0, 500) : 'processing failed',
			},
		});
		throw error;
	}
};

/** An error for the log: what it says, without the address of a stored file, which holds the photo's name. */
const withoutAddresses = (error: unknown): string => String(error).replace(/\bmedia\/[^\s"']+/g, 'a file');

/** What one rendering pass made: new files, the versions with their outcome, and what it noticed. */
export interface RenderedPhoto {
	added: ImageDerivative[];
	made: MediaVersion[];
	warnings: Set<MediaWarning>;
	skipped: number;
	placeholder: { dominantColor: string; thumbHash: string };
}

/**
 * Renders a photo's files from its original's bytes (media steps 2b and 3): the pictures made once per photo that
 * `have` lacks, then each version given, each failing alone (its half-made files deleted). Reprocess passes the
 * versions being made and the photo's own placeholder; Replace passes every version, nothing in `have`, and a fresh
 * placeholder. `onPlanned` hears the number of files to make, `onFile` each one made, for C08's progress.
 */
export const renderPhoto = async (
	deps: ProcessMediaAssetDeps,
	asset: MediaAsset,
	bytes: Uint8Array,
	probe: ImageProbe,
	versions: readonly MediaVersion[],
	have: ReadonlySet<string>,
	options: {
		freshPlaceholder?: boolean;
		onPlanned?: (total: number) => Promise<void>;
		onFile?: () => Promise<void>;
	} = {},
): Promise<RenderedPhoto> => {
	const source = { width: probe.width, height: probe.height };
	const placeholder =
		!options.freshPlaceholder && asset.dominantColor && asset.thumbHash
			? { dominantColor: asset.dominantColor, thumbHash: asset.thumbHash }
			: await deps.codec.placeholder(bytes);
	const roles = await deps.roles.list();
	const profiles = new Map((await deps.profiles?.list())?.map((profile) => [profile.key, profile]));
	const brand = versions.some((version) => version.fill === 'brand')
		? await (deps.brandColour?.() ?? Promise.resolve(null))
		: null;
	let logo: Promise<Uint8Array | null> | null = null;
	const added: ImageDerivative[] = [];
	const made: MediaVersion[] = [];
	const warnings = new Set<MediaWarning>();
	let skipped = 0;

	const write = async (key: (sha256: string) => string, spec: Parameters<ImageCodecPort['render']>[1]) => {
		const rendered = await deps.codec.render(bytes, spec);
		const storageKey = key(rendered.sha256);
		await writePicture(deps, asset, storageKey, rendered, spec.format);
		await options.onFile?.();
		return { storageKey, rendered };
	};

	// Plan everything first, so the files to make are known before the first one is written.
	const perPhoto = planDerivatives({
		asset,
		source,
		roles,
		servesAsPrimary: asset.servesAsPrimary,
	}).derivatives.filter(
		(planned) => PER_PHOTO_ROLES.has(planned.role) && !have.has(`${planned.role}@${planned.spec.width}`),
	);
	const planned = versions.map((version) => {
		const profile = profiles.get(version.profileKey) ?? null;
		const refusal = checkVersionRequest({
			profile,
			fill: version.fill,
			source,
			byteSize: bytes.byteLength,
			contentType: asset.originalFormat,
		});
		if (refusal) return { version, profile: null, refusal, plan: null };
		// checkVersionRequest refuses a missing profile (profile_unknown), so there is one here.
		const known = profile as MediaProfile;
		const plan = planVersion({
			profile: known,
			fill: version.fill,
			roles,
			source,
			maxDisplayWidth: asset.maxDisplayWidth,
			colours: { dominant: placeholder.dominantColor, brand: version.fill === 'brand' ? brand : null },
			focal: asset.focal ?? null,
		});
		return { version, profile: known, refusal: null, plan };
	});
	await options.onPlanned?.(perPhoto.length + planned.reduce((sum, row) => sum + (row.plan?.files.length ?? 0), 0));

	// Pictures made once per photo (link preview, status card, feed square, email picture), only those missing.
	for (const one of perPhoto) {
		const stripLogo = one.brandStrip ? await (logo ??= deps.brandLogo?.() ?? Promise.resolve(null)) : null;
		const spec = stripLogo ? { ...one.spec, stripLogo } : one.spec;
		const { storageKey, rendered } = await write(
			(sha256) =>
				derivativeStorageKey({
					assetId: asset.id,
					slug: asset.slug,
					role: one.role,
					width: one.spec.width,
					sha256,
					format: one.spec.format,
				}),
			spec,
		);
		added.push({
			role: one.role,
			storageKey,
			width: rendered.width,
			height: rendered.height,
			byteSize: rendered.bytes.byteLength,
			format: spec.format,
			roleVersion: one.roleVersion,
			versionId: null,
		});
	}

	for (const row of planned) {
		if (row.refusal !== null) {
			made.push({ ...row.version, state: 'failed', error: row.refusal });
			continue;
		}
		const { version, profile, plan } = row;
		if (checkProfileMinSize(profile, source).result === 'warn') warnings.add('below_recommended_size');
		skipped += plan.skipped.length;
		if (plan.files.length === 0) {
			made.push({ ...version, state: 'failed', error: 'too_small' });
			continue;
		}
		const files: ImageDerivative[] = [];
		try {
			for (const file of plan.files) {
				const { storageKey, rendered } = await write(
					(sha256) =>
						versionStorageKey({
							assetId: asset.id,
							versionId: version.id,
							slug: asset.slug,
							role: file.role,
							width: file.spec.width,
							sha256,
							format: file.spec.format,
						}),
					file.spec,
				);
				files.push({
					role: file.role,
					storageKey,
					width: rendered.width,
					height: rendered.height,
					byteSize: rendered.bytes.byteLength,
					format: file.spec.format,
					roleVersion: file.roleVersion,
					versionId: version.id,
				});
			}
		} catch (error) {
			// Half made: its files go, it can be tried again, and the other versions still get made. Nothing makes it again by itself.
			deps.warn?.(`Photo ${asset.id}: version ${version.id} not made (${withoutAddresses(error)})`);
			if (files.length > 0) {
				await deps.queue.enqueue({
					type: 'delete-objects',
					keys: files.map((row) => row.storageKey),
					urls: asset.visibility === 'public' ? files.map((row) => deps.storage.getUrl(row.storageKey)) : [],
				});
			}
			made.push({ ...version, state: 'failed', error: 'render_failed' });
			continue;
		}
		added.push(...files);
		made.push({ ...version, state: 'ready', error: null, profileVersion: profile.version });
	}
	if (skipped > 0) warnings.add('role_width_skipped');
	return { added, made, warnings, skipped, placeholder };
};

const makeVersions = async (
	deps: ProcessMediaAssetDeps,
	asset: MediaAsset,
	bytes: Uint8Array | null,
	probe: ImageProbe | null,
): Promise<ProcessOutcome> => {
	const now = deps.now().toISOString();
	// Called only for a photo with versions (`versioned`).
	const asked = (asset.versions as MediaVersion[]).filter((version) => version.state === 'making');
	if (!bytes || !probe) {
		const versions = asked.map((version) => ({ ...version, state: 'failed' as const, error: 'original_gone' }));
		await deps.assets.settleVersions({
			assetId: asset.id,
			set: { processing: { ...asset.processing, state: 'ready', error: null, processedAt: now } },
			addDerivatives: [],
			versions,
		});
		return { status: 'ready', rendered: 0, skipped: 0 };
	}
	const have = new Set(asset.derivatives.filter((row) => !row.versionId).map((row) => `${row.role}@${row.width}`));
	const { added, made, warnings, skipped, placeholder } = await renderPhoto(deps, asset, bytes, probe, asked, have);

	const stored = await deps.assets.settleVersions({
		assetId: asset.id,
		set: {
			width: probe.width,
			height: probe.height,
			dominantColor: placeholder.dominantColor,
			thumbHash: placeholder.thumbHash,
			warnings: [...warnings],
			processing: { ...asset.processing, state: 'ready', error: null, processedAt: now },
		},
		addDerivatives: added,
		versions: made,
	});
	await runAgain(deps, asset, stored);
	return { status: 'ready', rendered: added.length, skipped };
};

/**
 * A product's first photo, with the sizes only such a photo needs (`primaryOnly` roles). The photo is marked here, by the
 * run that makes them, and not by the save that asks for it: one that isn't marked still lacks them. While another run
 * has the photo, this one only marks it: that run finds the mark at its end and asks for one more.
 *
 * The mark says that they are wanted and not that they are there, as it stands before the first of them is made. So asked
 * again, the photo's files are looked at, and nothing is made when they are all there.
 */
export const processMainPhoto = async (
	deps: ProcessMediaAssetDeps,
	input: { assetId: string },
): Promise<ProcessOutcome> => {
	const photo = await deps.assets.change(input.assetId, { servesAsPrimary: true });
	if (photo && hasMainSizes(photo, await deps.roles.list())) return { status: 'ready', rendered: 0, skipped: 0 };
	return processMediaAsset(deps, { assetId: input.assetId, reprocess: true });
};

/** Whether a photo that was made has every size only a main photo gets, as far as it is large enough for them. */
const hasMainSizes = (photo: MediaAsset, roles: readonly MediaRoleDefinition[]): boolean => {
	if (!wasReady(photo) || photo.width === null || photo.height === null) return false;
	const have = new Set(photo.derivatives.map((file) => `${file.role}@${file.width}`));
	return planDerivatives({
		asset: photo,
		source: { width: photo.width, height: photo.height },
		roles: roles.filter((role) => role.primaryOnly),
		servesAsPrimary: true,
	}).derivatives.every((file) => have.has(`${file.role}@${file.spec.width}`));
};

/**
 * One more run when something it makes files for was asked while this one ran, when no other job could claim the photo:
 * a version, or the main photo's sizes of a photo that became a product's first one.
 */
const runAgain = async (deps: ProcessMediaAssetDeps, asset: MediaAsset, stored: MediaAsset | null): Promise<void> => {
	if (!stored) return;
	const reason = stored.versions?.some((version) => version.state === 'making')
		? 'versions'
		: stored.servesAsPrimary && !asset.servesAsPrimary
			? 'primary'
			: null;
	if (reason) await deps.queue.enqueue({ type: 'reprocess', assetId: asset.id, reason });
};

/**
 * Asks for the files that the photo's record lists as no longer needed. The photo is done without it: with the queue away
 * they stay on that list, where the daily sweep finds them.
 */
const deleteListed = (deps: ProcessMediaAssetDeps, asset: MediaAsset, now: Date): Promise<void> =>
	deleteKeptDue(deps, asset, now).catch((error: unknown) =>
		deps.warn?.(
			`Photo ${asset.id}: files it no longer needs wait for the daily sweep (${withoutAddresses(error)})`,
		),
	);

/**
 * Records a successful run and retires every object the new derivative set dropped. The list of files to delete is written
 * as it was when the run took the photo: what this run wrote is the photo's own now. An email picture under a name the
 * photo no longer has stays for emails already sent, and Clean up lists it from here on.
 */
const settle = async (
	deps: ProcessMediaAssetDeps,
	asset: MediaAsset,
	outcome: ProcessOutcome,
	made: MediaAssetChange & Pick<MediaAsset, 'derivatives'>,
): Promise<ProcessOutcome> => {
	const kept = new Set(made.derivatives.map((derivative) => derivative.storageKey));
	// Email pictures are kept for good (R6-1), even when a reprocess drops them from the photo.
	const dropped = asset.derivatives.filter(
		(derivative) => !kept.has(derivative.storageKey) && !isEmailPictureKey(derivative.storageKey),
	);
	const discardOriginal = asset.purpose === 'review' && asset.originalStorageKey !== null;
	const now = deps.now();
	const gone = keptNow(dropped, discardOriginal ? asset.originalStorageKey : null, now);

	const leaving = emailPicturesLeaving(asset, kept, 'replaced', now, null);

	const stored = await inOneStep(deps, async () => {
		const photo = await deps.assets.change(asset.id, {
			...made,
			...(discardOriginal ? { originalStorageKey: null } : {}),
			keptFiles: [...(asset.keptFiles ?? []), ...(gone ? [gone] : [])],
			processing: { state: 'ready', error: null, processedAt: now.toISOString() },
		});
		if (photo && leaving.length) await deps.emailPictures?.keep(leaving);
		return photo;
	});
	if (stored) await deleteListed(deps, stored, now);
	await runAgain(deps, asset, stored);
	return outcome;
};

/**
 * A photo that may not be opened, or isn't one. An upload that never was ready goes: its object is deleted and the asset records
 * why. A photo that was ready keeps its original, its pictures and its place on every page, whatever limit it is over now; only the
 * versions it was opened for have failed.
 */
const reject = async (
	deps: ProcessMediaAssetDeps,
	asset: MediaAsset,
	originalKey: string,
	reason: string,
): Promise<ProcessOutcome> => {
	const kept = wasReady(asset);
	const now = deps.now();
	const gone = kept ? null : keptNow([], originalKey, now);
	const asked = (asset.versions ?? []).filter((version) => version.state === 'making');
	const stored = await deps.assets.settleVersions({
		assetId: asset.id,
		set: {
			...(gone ? { originalStorageKey: null, keptFiles: [...(asset.keptFiles ?? []), gone] } : {}),
			processing: { ...asset.processing, state: kept ? 'ready' : 'failed', error: kept ? null : reason },
		},
		addDerivatives: [],
		versions: asked.map((version) => ({ ...version, state: 'failed' as const, error: reason })),
	});
	if (kept) {
		const what = asked.map((version) => version.id).join(', ') || 'its pictures again';
		deps.warn?.(`Photo ${asset.id} stays as it was: ${what} can't be made (${reason})`);
		await runAgain(deps, asset, stored);
	} else if (stored) await deleteListed(deps, stored, now);
	return { status: 'rejected', reason };
};
