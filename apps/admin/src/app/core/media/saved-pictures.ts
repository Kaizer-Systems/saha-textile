import type { WritableSignal } from '@angular/core';

import type { IAttachment } from '@data-access/interfaces/attachment.interface';

import { type MediaGateway, PICTURE_PLACEHOLDER } from './media.gateway';

/** A saved picture nobody has read: its id and the version it was chosen with, which is all a save sends. */
export const pictureById = (id: string, versionId: string | undefined): IAttachment =>
	({ id, original_url: PICTURE_PLACEHOLDER, ...(versionId ? { versionId } : {}) }) as unknown as IAttachment;

/**
 * Puts a form's saved pictures in its tiles, in their saved order, all at once by their ids; each tile then gets its
 * picture as it arrives. One that can't be read keeps its place, its version and the placeholder, so a save never
 * drops a picture nobody took off. A tile a person has taken off or picked anew meanwhile stays as they left it.
 */
export function showSavedPictures(
	media: Pick<MediaGateway, 'get'>,
	tiles: WritableSignal<IAttachment[]>,
	ids: readonly string[],
	versions: Readonly<Record<string, string>> | undefined,
): void {
	const saved = ids.map((id) => ({ id, versionId: versions?.[id], tile: pictureById(id, versions?.[id]) }));
	tiles.set(saved.map(({ tile }) => tile));
	for (const { id, versionId, tile } of saved) {
		media.get(id).subscribe({
			next: (picture) => {
				const arrived = versionId ? ({ ...picture, versionId } as IAttachment) : picture;
				tiles.update((now) => now.map((one) => (one === tile ? arrived : one)));
			},
			// The notice of the failed call says why; the tile stays by its id.
			error: () => undefined,
		});
	}
}
