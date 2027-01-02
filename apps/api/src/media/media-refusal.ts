import { HttpException, HttpStatus } from '@nestjs/common';
import type { MediaProfile } from '@saha-textile/contracts';
import {
	MEDIA_INGEST_POLICY,
	MEDIA_NAME_MAX,
	PHOTO_FORMATS,
	PROCESSED_PHOTO_TYPES,
	maxMegapixels,
} from '@saha-textile/core-domain';

import { domainRefusal } from '../auth/domain-refusal';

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
} as const;

/** The figures a refusal's words name on the screen, sent beside its code. */
export type RefusalValues = Record<string, string | number>;

/** The same limits as values, by the code of the refusal whose words name them (`media_refused_<code>` in the admin). */
export const LIMIT_VALUES: Readonly<Partial<Record<string, RefusalValues>>> = {
	photo_type_waits: { types: PHOTO_LIMIT_WORDS.processedTypes },
	type_not_accepted: { types: PHOTO_LIMIT_WORDS.processedTypes },
	too_large: { mb: PHOTO_LIMIT_WORDS.megabytes },
	too_long: { max: MEDIA_NAME_MAX },
};

/** A photo with more pixels than one of its type may have; a few types have a lower limit than the others. */
export const tooManyPixels = (contentType: string): HttpException => {
	const values = { px: MEDIA_INGEST_POLICY.maxLongEdge, mp: maxMegapixels(contentType) };
	return domainRefusal(
		'too_many_pixels',
		`The photo is larger than ${values.px} px on its long edge or ${values.mp} megapixels`,
		values,
	);
};

/** What an image profile asks of a photo, for the refusal of a version: its own limits, which may be below the policy's. */
export const profileLimits = (profile: Pick<MediaProfile, 'accepts' | 'maxBytes' | 'minSize'>): RefusalValues => ({
	types: photoTypeNames(profile.accepts),
	mb: megabytes(profile.maxBytes),
	...(profile.minSize ? { px: profile.minSize.px } : {}),
});

/**
 * A media decision the calling screen should explain in words: an over-cap photo, an image
 * still in use, missing alt text, a link that is not a YouTube video.
 *
 * The global exception filter replaces every exception's text with a generic safe message,
 * except field `issues`, which it passes through. So a refusal travels as one issue carrying
 * our own wording and a stable `code` — the same shape `domainRefusal` uses for auth — and the
 * admin and storefront say it in the reader's language by its code, with the figures in `params`. Nothing internal is
 * ever in it.
 */
export function mediaRefusal(status: HttpStatus, code: string, message: string, params?: RefusalValues): HttpException {
	return new HttpException(
		{ message: 'Validation failed', issues: [{ path: 'request', message, code, ...(params ? { params } : {}) }] },
		status,
	);
}
