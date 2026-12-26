import { HttpException, HttpStatus } from '@nestjs/common';
import { MEDIA_INGEST_POLICY, PHOTO_FORMATS, PROCESSED_PHOTO_TYPES } from '@saha-textile/core-domain';

/** A byte limit in whole megabytes, as the limits are set. */
export const megabytes = (bytes: number): number => Math.round(bytes / (1024 * 1024));

/** Photo types by the names the worker gives them, for a sentence: `JPEG, PNG, WEBP`. */
export const photoTypeNames = (types: readonly string[]): string =>
	types.map((type) => (PHOTO_FORMATS[type] ?? type).toUpperCase()).join(', ');

/**
 * The limits of a photo upload in words, read from the ingest policy and from the list of types the worker reads, so
 * a limit that changes changes its message with it: no message holds a figure or a list of its own.
 */
export const PHOTO_LIMIT_WORDS = {
	/** Every type the worker makes versions from. */
	processedTypes: photoTypeNames(PROCESSED_PHOTO_TYPES),
	megabytes: megabytes(MEDIA_INGEST_POLICY.maxBytes),
	pixels: `${MEDIA_INGEST_POLICY.maxLongEdge} px on its long edge or ${MEDIA_INGEST_POLICY.maxMegapixels} megapixels`,
} as const;

/**
 * A media decision the calling screen should explain in words: an over-cap photo, an image
 * still in use, missing alt text, a link that is not a YouTube video.
 *
 * The global exception filter replaces every exception's text with a generic safe message,
 * except field `issues`, which it passes through. So a refusal travels as one issue carrying
 * our own wording and a stable `code` — the same shape `domainRefusal` uses for auth — and the
 * admin and storefront read it with `readApiErrorMessage`. Nothing internal is ever in it.
 */
export function mediaRefusal(
	status: HttpStatus,
	code: string,
	message: string,
	extra: Record<string, unknown> = {},
): HttpException {
	return new HttpException(
		{ message: 'Validation failed', issues: [{ path: 'request', message, code, ...extra }] },
		status,
	);
}
