import type { MediaPurpose } from '@saha-textile/contracts';

import {
	PHOTO_UPLOAD_MAX_BYTES,
	REVIEW_PHOTO_MAX_BYTES,
	VERSION_BYTES_PER_PIXEL,
	isProcessedPhoto,
} from '../catalog/media-files';

/**
 * Ingest policy (`DEC-MEDIA-CAPS`, locked 2026-11-02). The presign handler refuses anything
 * outside it before a byte moves; the worker re-checks the decoded image, which is the real
 * trust boundary. Served to clients through `GET /media/upload-rules`.
 */
export const MEDIA_INGEST_POLICY = {
	/** 100 MB since 2 Dec 2026 (owner): a full-size JPEG at quality 100 uploads as it is. Was 25 MB. */
	maxBytes: PHOTO_UPLOAD_MAX_BYTES,
	/** A customer's review photo keeps 25 MB. */
	reviewMaxBytes: REVIEW_PHOTO_MAX_BYTES,
	/** 8192 px since media step 2 (decision 8, 15 Nov 2026): a 48 MP iPhone photo is 8064 px wide. */
	maxLongEdge: 8192,
	maxMegapixels: 50,
	/** Short-edge floor per purpose; absent means no hard floor. */
	minShortEdge: { product: 1600, category: 1600 } as Readonly<Partial<Record<MediaPurpose, number>>>,
	/** Off-target uploads beyond this fraction warn, then letterbox on white. */
	aspectWarnTolerance: 0.05,
	targetAspect: {
		product: { width: 3, height: 4 },
		category: { width: 3, height: 4 },
		/** Blog covers are 2:1 (blog brief, 2026-11-08): list card, post header, home rail and share card. */
		blog: { width: 2, height: 1 },
		/** Store photos are 4:3 (stores brief, 2026-11-08): the photo box on each Contact Us card. */
		store: { width: 4, height: 3 },
		avatar: { width: 1, height: 1 },
		icon: { width: 1, height: 1 },
	} as Readonly<Partial<Record<MediaPurpose, { width: number; height: number }>>>,
	/** Below this long edge a review photo still uploads, with a warning. */
	reviewWarnBelowLongEdge: 500,
	/** Blog photos below this warn (2:1 at ≥2400×1200 is the recommendation). */
	blogRecommendedWidth: 2400,
	/** Store photos below this warn (4:3 at ≥1600×1200 is the recommendation). */
	storeRecommendedWidth: 1600,
	maxReviewPhotos: 5,
	/** JPEG and PNG; WebP, GIF (its first frame) and AVIF since media step 5. Versions are never AVIF (owner lock). */
	acceptedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'] as const,
	/** Presigned upload lifetime. */
	uploadUrlTtlSeconds: 900,
	/**
	 * One version's files, in bytes for each pixel of the photo (counted up to the largest size made): the storage
	 * check's estimate before a version is made (R4-7). Pixels since 2 Dec 2026, not a share of the original's bytes,
	 * which went wrong once originals came at quality 100.
	 */
	versionBytesPerPixel: VERSION_BYTES_PER_PIXEL,
	/** Moderation preview lifetime for private review photos. */
	signedPreviewTtlSeconds: 600,
	/** Orphans wait this long between soft and hard delete. */
	gcGraceDays: 30,
	/** A fresh upload is never a GC candidate: the admin may still be attaching it. */
	gcRecencyGuardHours: 48,
} as const;

/**
 * The photo types that may have fewer megapixels than `maxMegapixels`, because the worker needs more memory to open them than any
 * other type: beside itself and 100 MB kept free, a worker of 1 GB has 664 MB for a photo. Measured on 31 Dec 2026.
 */
export const MEGAPIXELS_BY_TYPE: Readonly<Record<string, number>> = {
	/** 50 to 74 bytes a pixel, most of it for one saved in passes: 574 MB at 8 megapixels, 714 MB at 10. */
	'image/jxl': 8,
	/** 23 bytes a pixel, and 29 with 10 or 12 bits a colour. */
	'image/avif': 20,
	/** 23 to 28 bytes a pixel, and 35 with more than 8 bits a colour. */
	'image/jp2': 16,
};

/** The most megapixels a photo of this type may have. */
export const maxMegapixels = (contentType: string): number =>
	MEGAPIXELS_BY_TYPE[contentType.toLowerCase()] ?? MEDIA_INGEST_POLICY.maxMegapixels;

/** The largest file a photo for this purpose may be. */
export const maxPhotoBytes = (purpose: MediaPurpose): number =>
	purpose === 'review' ? MEDIA_INGEST_POLICY.reviewMaxBytes : MEDIA_INGEST_POLICY.maxBytes;

/** Cache header for content-hashed, never-overwritten derivative keys. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** How far `width × height` is from a target aspect, as a fraction of the target. */
export const aspectDeviation = (width: number, height: number, target: { width: number; height: number }): number => {
	const actual = width / height;
	const wanted = target.width / target.height;
	return Math.abs(actual - wanted) / wanted;
};

export type IngestRefusal =
	| { code: 'type_not_accepted' }
	| { code: 'too_large'; maxBytes: number }
	| { code: 'too_many_pixels'; maxLongEdge: number; maxMegapixels: number }
	| { code: 'below_minimum'; minShortEdge: number };

export type IngestWarning = 'aspect_off_target' | 'below_recommended_size';

/**
 * The limits every photo uploaded with image profiles (media step 2) meets, whatever it is for: one of the types the
 * worker reads (`PHOTO_FORMATS`), the policy's `maxBytes` and `maxLongEdge`, and its type's `maxMegapixels`. Each profile's own
 * rules come on top. Uploads without profiles (customer review photos) keep the shorter `acceptedTypes` list in `checkIngest`.
 */
export const checkCaps = (input: {
	contentType: string;
	byteSize: number;
	width: number;
	height: number;
}): Exclude<IngestRefusal, { code: 'below_minimum' }> | null => {
	const policy = MEDIA_INGEST_POLICY;
	if (!isProcessedPhoto(input.contentType)) return { code: 'type_not_accepted' };
	if (input.byteSize > policy.maxBytes) return { code: 'too_large', maxBytes: policy.maxBytes };
	const megapixels = maxMegapixels(input.contentType);
	if (
		Math.max(input.width, input.height) > policy.maxLongEdge ||
		input.width * input.height > megapixels * 1_000_000
	) {
		return { code: 'too_many_pixels', maxLongEdge: policy.maxLongEdge, maxMegapixels: megapixels };
	}
	return null;
};

/**
 * Checks an upload's declared shape against the policy. Used twice: at presign with the
 * dimensions the browser decoded, and in the worker with the dimensions sharp decoded.
 */
export const checkIngest = (input: {
	purpose: MediaPurpose;
	contentType: string;
	byteSize: number;
	width: number;
	height: number;
}): { refusal: IngestRefusal | null; warnings: IngestWarning[] } => {
	const policy = MEDIA_INGEST_POLICY;
	if (!(policy.acceptedTypes as readonly string[]).includes(input.contentType)) {
		return { refusal: { code: 'type_not_accepted' }, warnings: [] };
	}
	const caps = checkCaps(input);
	if (caps) return { refusal: caps, warnings: [] };
	const longEdge = Math.max(input.width, input.height);
	const shortEdge = Math.min(input.width, input.height);
	const maxBytes = maxPhotoBytes(input.purpose);
	if (input.byteSize > maxBytes) return { refusal: { code: 'too_large', maxBytes }, warnings: [] };
	const floor = policy.minShortEdge[input.purpose];
	if (floor && shortEdge < floor) {
		return { refusal: { code: 'below_minimum', minShortEdge: floor }, warnings: [] };
	}

	const warnings: IngestWarning[] = [];
	const target = policy.targetAspect[input.purpose];
	if (target && aspectDeviation(input.width, input.height, target) > policy.aspectWarnTolerance) {
		warnings.push('aspect_off_target');
	}
	if (input.purpose === 'review' && longEdge < policy.reviewWarnBelowLongEdge) {
		warnings.push('below_recommended_size');
	}
	if (input.purpose === 'blog' && input.width < policy.blogRecommendedWidth) {
		warnings.push('below_recommended_size');
	}
	if (input.purpose === 'store' && input.width < policy.storeRecommendedWidth) {
		warnings.push('below_recommended_size');
	}
	return { refusal: null, warnings };
};
