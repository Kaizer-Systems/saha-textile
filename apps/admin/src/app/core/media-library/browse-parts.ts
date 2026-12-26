import { ExportRefusal, LIST_READS } from '@core/lists/every-row';

import type { MediaBrowseQuery, MediaBrowseResponse } from './media-library.gateway';

type Read = (query: Partial<MediaBrowseQuery>) => Promise<MediaBrowseResponse>;

/** How many files one part of a view holds: the most the server hands over at a time. */
export const MEDIA_PART = 200;

/**
 * A view of the media library as far as the person has scrolled: its first `parts` parts as one answer, in the list's
 * own order. `before` is the view as it stands on the screen, when only its next part is wanted.
 *
 * A file added or deleted meanwhile moves the ones behind it, so the next part could leave one out or bring one twice.
 * So after each part the last file before it is asked for again at its place: when another one stands there, or a file
 * comes a second time, the view is read again from its start; so it is when `changed` says the library has changed since
 * `before` was read. When it keeps changing (`LIST_READS` times), or the next part can't be read, what was on the screen
 * stays and the next scroll asks again.
 */
export async function browseParts(
	read: Read,
	query: Partial<MediaBrowseQuery>,
	parts: number,
	before?: MediaBrowseResponse,
	changed = false,
): Promise<MediaBrowseResponse> {
	try {
		const longer = before && !changed && (await next(read, query, before));
		if (longer) return longer;
		for (let attempt = 1; attempt <= LIST_READS; attempt += 1) {
			const whole = await fromStart(read, query, parts);
			if (whole) return whole;
		}
		throw new ExportRefusal('list_changed');
	} catch (error) {
		if (before) return { ...before };
		throw error;
	}
}

/** The view read from its start; null when it changed on the way. */
async function fromStart(
	read: Read,
	query: Partial<MediaBrowseQuery>,
	parts: number,
): Promise<MediaBrowseResponse | null> {
	let view: MediaBrowseResponse | null = await read({ ...query, page: 1, pageSize: MEDIA_PART });
	for (let part = 2; view && part <= parts && view.files.length < view.total; part += 1)
		view = await next(read, query, view);
	return view;
}

/** The view with its next part; null when the files before it moved. */
async function next(
	read: Read,
	query: Partial<MediaBrowseQuery>,
	view: MediaBrowseResponse,
): Promise<MediaBrowseResponse | null> {
	const held = view.files.length;
	const part = await read({ ...query, page: Math.floor(held / MEDIA_PART) + 1, pageSize: MEDIA_PART });
	const [last] = (await read({ ...query, page: held, pageSize: 1 })).files;
	const met = new Set(view.files.map((file) => file.id));
	if (last?.id !== view.files.at(-1)?.id || part.files.some((file) => met.has(file.id))) return null;
	return { ...part, files: [...view.files, ...part.files] };
}
