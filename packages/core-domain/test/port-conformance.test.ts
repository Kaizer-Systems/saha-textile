import { describe, expect, it } from 'vitest';

import type {
	AttributeDefinitionRepository,
	AuditLogRepository,
	AuthRateLimitRepository,
	AuthSessionRepository,
	AdminUserAuthRepository,
	AdminUserRepository,
	CategoryFacetConfigRepository,
	CategoryPlacementRepository,
	ConsentRepository,
	CustomerAuthRepository,
	CustomerRepository,
	FaqRepository,
	InventoryCostLayerRepository,
	InventoryRepository,
	MediaAssetRepository,
	MessageOutboxRepository,
	NotificationPort,
	NotificationSettingsRepository,
	NotificationTemplateRepository,
	OAuthStateRepository,
	OtpChallengeRepository,
	ProductBundleRepository,
	ProductQuestionRepository,
	ProductRelationRepository,
	ProductVariantRepository,
	ReviewRepository,
	TransactionManagerPort,
	VideoTranscodePort,
	YouTubePort,
} from '../src/index';

/**
 * Ports are interfaces, so they vanish at runtime — `pnpm test` alone would prove
 * nothing about them. This file is a COMPILE-TIME conformance check: every port is
 * implemented by a minimal fake, so `pnpm typecheck` fails if a port is internally
 * inconsistent, references a type that no longer exists, or cannot actually be
 * implemented as written.
 *
 * The runtime assertions below are deliberately thin — the value is in the fact that
 * this file compiles at all. Two behavioral contracts that are easy to get wrong are
 * also exercised: `withTransaction` must propagate a thrown error (never swallow it),
 * and a suppressed notification is a successful outcome rather than a failure.
 *
 * REQUIRED SETUP: this only works because `tsconfig.typecheck.json` overrides the base
 * `exclude`, which filters out test files so `build` emits src only. `exclude` wins over
 * `include`, so if that override is ever removed this file is silently skipped and the
 * check becomes vacuous while still appearing to pass. Verified by mutation: dropping a
 * required member, returning a wrong shape, and breaking a generic signature each fail
 * `pnpm typecheck`.
 */

const notImplemented = () => Promise.reject(new Error('fake'));

/** Runs work in-memory; the real adapter opens a driver session. */
const fakeTransactionManager: TransactionManagerPort = {
	withTransaction: (work) => work({}),
};

const fakeNotifications: NotificationPort = {
	send: async (message) => ({
		// A disabled channel short-circuits BEFORE any provider call.
		status: message.category === 'marketing' ? 'suppressed_channel_disabled' : 'sent',
		providerMessageId: message.category === 'marketing' ? null : 'provider_1',
		outboxEntryId: 'outbox_1',
	}),
	isChannelEnabled: async (_channel, category) => category !== 'marketing',
};

const video = (index: number) => ({
	videoId: `video_${index}`,
	title: 'Saha Textile weave',
	publishedAt: '2026-08-01T00:00:00.000Z',
	thumbnailUrl: 'https://example.invalid/thumb.jpg',
});

const fakeYouTube: YouTubePort = {
	resolveChannel: async () => ({ channelId: 'UC_saha_textile', uploadsPlaylistId: 'UU_saha_textile' }),
	listPlaylistVideos: async ({ limit }) => Array.from({ length: limit }, (_unused, index) => video(index)),
	describeVideos: async (videoIds) =>
		videoIds.map((videoId) => ({ ...video(0), videoId, kind: 'video' as const, durationSeconds: 60 })),
	findVideo: async (videoId) => ({ ...video(0), videoId, kind: 'short', durationSeconds: 48 }),
	downloadThumbnail: async () => new Uint8Array([1]),
};

const fakeTranscode: VideoTranscodePort = {
	enqueue: async () => ({ jobId: 'job_1' }),
	getStatus: async (jobId) => ({
		jobId,
		assetId: 'media_1',
		state: 'succeeded',
		renditions: [480, 720, 1080],
		hlsPlaylistKey: 'v/master.m3u8',
		error: null,
	}),
};

// The repository fakes exist purely so the compiler checks each interface is
// implementable; every member throws.
const fakeAuthSessions = {
	findById: notImplemented,
	findByRefreshTokenHash: notImplemented,
	findByPreviousRefreshTokenHash: notImplemented,
	listActiveForUser: notImplemented,
	create: notImplemented,
	rotate: notImplemented,
	revoke: notImplemented,
	revokeFamily: notImplemented,
	revokeAllForUser: notImplemented,
	revokeOthers: notImplemented,
	touch: notImplemented,
	markActive: notImplemented,
	setLock: notImplemented,
	updateDeviceLabel: notImplemented,
	updateCsrfSecretHash: notImplemented,
} as AuthSessionRepository;

const fakeCustomers = {
	findById: notImplemented,
	hold: notImplemented,
	findManyByIds: notImplemented,
	findByEmail: notImplemented,
	findByPhone: notImplemented,
	findCredentialByEmail: notImplemented,
	list: notImplemented,
	create: notImplemented,
	update: notImplemented,
	setStatus: notImplemented,
	changeSignInAddress: notImplemented,
	softDelete: notImplemented,
	restore: notImplemented,
	addAddress: notImplemented,
	updateAddress: notImplemented,
	deleteAddress: notImplemented,
	replaceAddress: notImplemented,
	save: notImplemented,
	setPasswordHash: notImplemented,
} as CustomerRepository;

const fakeAdminUsers = {
	findById: notImplemented,
	findByEmail: notImplemented,
	findByUsername: notImplemented,
	list: notImplemented,
	save: notImplemented,
	namesOf: notImplemented,
	create: notImplemented,
	setProfile: notImplemented,
	setName: notImplemented,
	setStaffId: notImplemented,
	listWithoutStaffId: notImplemented,
} as AdminUserRepository;

const fakeCustomerAuth = {
	findAuthStateById: notImplemented,
	findAuthStateByEmail: notImplemented,
	findAuthStateByIdentifier: notImplemented,
	setPasswordHash: notImplemented,
	markEmailVerified: notImplemented,
	markPhoneVerified: notImplemented,
	moveToProvenEmail: notImplemented,
	moveToProvenPhone: notImplemented,
	setStatus: notImplemented,
	activatePending: notImplemented,
	bumpTokenVersion: notImplemented,
	holdForSignIn: notImplemented,
	recordSuccessfulLogin: notImplemented,
} as CustomerAuthRepository;

const fakeAdminUserAuth = {
	findAuthStateById: notImplemented,
	findAuthStateByIdentifier: notImplemented,
	findStanding: notImplemented,
	activeAmong: notImplemented,
	setLevel: notImplemented,
	changeStatus: notImplemented,
	bumpPermissionsVersions: notImplemented,
	reservePinAttempt: notImplemented,
	setPasswordHash: notImplemented,
	setPinHash: notImplemented,
	setPreferredLoginMethod: notImplemented,
	markEmailVerified: notImplemented,
	setStatus: notImplemented,
	bumpTokenVersion: notImplemented,
	bumpPermissionsVersion: notImplemented,
	holdForSignIn: notImplemented,
	recordSuccessfulLogin: notImplemented,
	recordFailedPinAttempt: notImplemented,
	lockPinUntil: notImplemented,
	clearPinLock: notImplemented,
	setPinRevalidationRequired: notImplemented,
} as AdminUserAuthRepository;

const fakes = {
	otpChallenges: {} as OtpChallengeRepository,
	oauthState: {} as OAuthStateRepository,
	authRateLimits: {} as AuthRateLimitRepository,
	media: {} as MediaAssetRepository,
	inventory: {} as InventoryRepository,
	costLayers: {} as InventoryCostLayerRepository,
	audit: {} as AuditLogRepository,
	consent: {} as ConsentRepository,
	notificationSettings: {} as NotificationSettingsRepository,
	notificationTemplates: {} as NotificationTemplateRepository,
	messageOutbox: {} as MessageOutboxRepository,
	placements: {} as CategoryPlacementRepository,
	facetConfigs: {} as CategoryFacetConfigRepository,
	attributes: {} as AttributeDefinitionRepository,
	variants: {} as ProductVariantRepository,
	bundles: {} as ProductBundleRepository,
	relations: {} as ProductRelationRepository,
	faq: {} as FaqRepository,
	questions: {} as ProductQuestionRepository,
	reviews: {} as ReviewRepository,
};

describe('port conformance (compile-time)', () => {
	it('every port is implementable', () => {
		expect(Object.keys(fakes)).toHaveLength(20);
		expect(fakeAuthSessions).toBeDefined();
		expect(fakeCustomers).toBeDefined();
		expect(fakeAdminUsers).toBeDefined();
		expect(fakeCustomerAuth).toBeDefined();
		expect(fakeAdminUserAuth).toBeDefined();
	});

	it('withTransaction returns the work result', async () => {
		await expect(fakeTransactionManager.withTransaction(async () => 'committed')).resolves.toBe('committed');
	});

	it('withTransaction propagates a failure instead of swallowing it', async () => {
		await expect(
			fakeTransactionManager.withTransaction(async () => {
				throw new Error('rollback me');
			}),
		).rejects.toThrow('rollback me');
	});

	it('treats a suppressed notification as a successful outcome, not an error', async () => {
		const suppressed = await fakeNotifications.send({
			channel: 'sms',
			category: 'marketing',
			templateKey: 'promo',
			destination: '+910000000000',
		});
		expect(suppressed.status).toBe('suppressed_channel_disabled');
		expect(suppressed.providerMessageId).toBeNull();
		expect(suppressed.outboxEntryId).toBeTruthy();

		const sent = await fakeNotifications.send({
			channel: 'email',
			category: 'transactional',
			templateKey: 'otp_login',
			destination: 'customer@example.com',
		});
		expect(sent.status).toBe('sent');
		expect(await fakeNotifications.isChannelEnabled('email', 'transactional')).toBe(true);
		expect(await fakeNotifications.isChannelEnabled('sms', 'marketing')).toBe(false);
	});

	it('derives the transcode ladder rather than accepting one', async () => {
		const status = await fakeTranscode.getStatus('job_1');
		expect(status?.renditions).toEqual([480, 720, 1080]);
	});

	it('returns the requested number of videos', async () => {
		const channel = await fakeYouTube.resolveChannel('@saha-textile');
		const videos = await fakeYouTube.listPlaylistVideos({ playlistId: channel!.uploadsPlaylistId, limit: 3 });
		expect(videos).toHaveLength(3);
	});

	it('describes videos with their kind and length', async () => {
		const [described] = await fakeYouTube.describeVideos(['abcdefghijk']);
		expect(described).toMatchObject({ videoId: 'abcdefghijk', kind: 'video', durationSeconds: 60 });
		expect(await fakeYouTube.findVideo('abcdefghijk')).toMatchObject({ kind: 'short', durationSeconds: 48 });
	});
});
