import { apiIssueCode } from '@shared/util/api-issue';

/**
 * Why a review or its photo was refused, by the API's code: the words the review form shows. The form checks the kind, the
 * size and the number of photos first, so most of these mean something changed meanwhile.
 */
export const REVIEW_REFUSALS: Readonly<Record<string, string>> = {
	already_reviewed: 'review_already_written',
	media_upload_not_found: 'review_photo_processing_failed',
	not_a_verified_buyer: 'review_after_delivery',
	photos_not_found: 'review_photo_not_usable',
	photos_not_owned: 'review_photo_not_usable',
	photos_not_ready: 'review_photo_not_usable',
	photos_too_many: 'review_photos_too_many',
	photos_wrong_purpose: 'review_photo_not_usable',
	too_large: 'review_photo_too_large',
	too_many_pixels: 'review_photo_too_many_pixels',
	type_not_accepted: 'review_photo_not_an_image',
};

/** The word key of a review's refusal; undefined for any other failure. */
export const reviewRefusalKey = (error: unknown): string | undefined => REVIEW_REFUSALS[apiIssueCode(error)];
