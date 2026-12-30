import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';

import { Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';

import type { IAttachment } from '@data-access/interfaces/attachment.interface';

import { showSavedPictures } from './saved-pictures';

type Tile = IAttachment & { versionId?: string };

function open(ids: string[], versions?: Record<string, string>) {
	const answers = new Map(ids.map((id) => [id, new Subject<IAttachment>()]));
	const tiles = signal<IAttachment[]>([]);
	showSavedPictures({ get: (id) => answers.get(id) as Subject<IAttachment> }, tiles, ids, versions);
	return {
		tiles,
		seen: () => tiles().map((tile) => [tile.id, (tile as Tile).versionId, tile.original_url]),
		arrive: (id: string) => answers.get(id)?.next({ id, original_url: `${id}.webp` } as unknown as IAttachment),
		refuse: (id: string, status: number) => answers.get(id)?.error(new HttpErrorResponse({ status })),
	};
}

const HOLDER = 'assets/images/product.png';

describe('the saved pictures of a form', () => {
	it('are all there by their ids at once, each with the version it was chosen with', () => {
		const page = open(['a', 'b'], { b: 'store_photo_4x3.blur' });
		expect(page.seen()).toEqual([
			['a', undefined, HOLDER],
			['b', 'store_photo_4x3.blur', HOLDER],
		]);
	});

	it('keep their saved order, whichever arrives first', () => {
		const page = open(['a', 'b', 'c'], { c: 'v3' });
		page.arrive('c');
		page.arrive('a');
		page.arrive('b');
		expect(page.seen()).toEqual([
			['a', undefined, 'a.webp'],
			['b', undefined, 'b.webp'],
			['c', 'v3', 'c.webp'],
		]);
	});

	it('that cannot be read stay in their place, with their version', () => {
		const page = open(['a', 'gone', 'c'], { gone: 'v2' });
		page.arrive('a');
		page.refuse('gone', 404);
		page.arrive('c');
		expect(page.seen()).toEqual([
			['a', undefined, 'a.webp'],
			['gone', 'v2', HOLDER],
			['c', undefined, 'c.webp'],
		]);
	});

	it('leave alone what a person did before they arrived', () => {
		const page = open(['a', 'b'], { a: 'v1' });
		const [, second] = page.tiles();
		// The first was picked anew in another version, behind the second.
		const anew = { id: 'a', original_url: 'new.webp', versionId: 'v2' } as unknown as IAttachment;
		page.tiles.set([second as IAttachment, anew]);
		page.arrive('a');
		page.arrive('b');
		expect(page.seen()).toEqual([
			['b', undefined, 'b.webp'],
			['a', 'v2', 'new.webp'],
		]);
		page.tiles.set([]);
		page.arrive('b');
		expect(page.seen()).toEqual([]);
	});

	it('are none for a record without pictures', () => {
		expect(open([]).seen()).toEqual([]);
	});
});
