import 'reflect-metadata';

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { AUDIENCE_KEY, PERMISSIONS_KEY, PUBLIC_ROUTE_KEY } from '../src/auth/session.guard';
import { PLACE_KEY, PLACE_KINDS, type PlaceMark } from '../src/locations/place.decorator';

/**
 * The route walk of the place guard (Users and Roles round 3, as decided 23 Dec 2026): EVERY admin route says how it
 * stands to the locations a person works at, in its own decorator or its controller's. A route added later with no
 * mark fails here, so it cannot be left open the way returns, credit notes, refund vouchers, expense bills and
 * e-documents were under the older list of path patterns (audit D-04, D-07, D-09).
 *
 * It reads what the guard reads: the metadata on each controller class and handler, found by importing every file
 * under `src` that declares a controller. Nothing is started and no database is touched.
 */

const SRC = resolve(__dirname, '../src');
const VERBS = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'ALL', 'OPTIONS', 'HEAD', 'SEARCH'];

interface WalkedRoute {
	file: string;
	controller: string;
	handler: string;
	verb: string;
	path: string;
	audience: string | undefined;
	isPublic: boolean;
	permissions: unknown;
	marks: PlaceMark[] | undefined;
}

function controllerFiles(directory: string): string[] {
	const found: string[] = [];
	for (const name of readdirSync(directory).sort()) {
		const path = join(directory, name);
		if (statSync(path).isDirectory()) found.push(...controllerFiles(path));
		else if (
			name.endsWith('.ts') &&
			!/\.(test|spec)\.ts$/.test(name) &&
			readFileSync(path, 'utf8').includes('@Controller(')
		)
			found.push(path);
	}
	return found;
}

const one = (value: unknown): string => (Array.isArray(value) ? String(value[0] ?? '') : String(value ?? ''));

async function walk(): Promise<WalkedRoute[]> {
	const routes: WalkedRoute[] = [];
	for (const file of controllerFiles(SRC)) {
		const exported = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
		for (const value of Object.values(exported)) {
			if (typeof value !== 'function' || Reflect.getMetadata('path', value) === undefined) continue;
			const controller = value as { name: string; prototype: object };
			const base = one(Reflect.getMetadata('path', controller));
			for (const name of Object.getOwnPropertyNames(controller.prototype)) {
				// By its descriptor: a getter on the class must not be run to look at it.
				const handler: unknown = Object.getOwnPropertyDescriptor(controller.prototype, name)?.value;
				if (typeof handler !== 'function' || Reflect.getMetadata('method', handler) === undefined) continue;
				const read = <T>(key: string): T | undefined =>
					(Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller)) as T | undefined;
				routes.push({
					file: relative(SRC, file).split(sep).join('/'),
					controller: controller.name,
					handler: name,
					verb: VERBS[Reflect.getMetadata('method', handler) as number] ?? '?',
					path: `/${[base, one(Reflect.getMetadata('path', handler))].filter((part) => part && part !== '/').join('/')}`,
					audience: read<string>(AUDIENCE_KEY),
					isPublic: read<boolean>(PUBLIC_ROUTE_KEY) === true,
					permissions: read<unknown>(PERMISSIONS_KEY),
					marks: read<PlaceMark[]>(PLACE_KEY),
				});
			}
		}
	}
	return routes;
}

/** A staff route: declared for the admin audience, or under /admin, and not open to the public. */
const isAdmin = (route: WalkedRoute) =>
	!route.isPublic && (route.audience === 'admin' || route.path.startsWith('/admin/') || route.path === '/admin');

const label = (route: WalkedRoute) =>
	`${route.verb} ${route.path}  (${route.file} ${route.controller}.${route.handler})`;

describe('place marks: every admin route says how it stands to locations', () => {
	it('finds no admin route without a mark, and no mark that cannot work', async () => {
		const routes = await walk();
		const admin = routes.filter(isAdmin);
		// The walk itself must have found the API: a wrong folder would pass an empty list.
		expect(routes.length).toBeGreaterThan(1000);
		expect(admin.length).toBeGreaterThan(900);

		const unmarked = admin.filter((route) => !route.marks?.length).map(label);
		const broken: string[] = [];
		for (const route of admin) {
			for (const mark of route.marks ?? []) {
				if (mark.how === 'free' && mark.reason.trim().length < 20)
					broken.push(`${label(route)}: says no reason`);
				if (mark.how === 'record') {
					if (!PLACE_KINDS.includes(mark.kind)) broken.push(`${label(route)}: unknown kind ${mark.kind}`);
					if (mark.from === 'params' && !route.path.split('/').includes(`:${mark.param}`))
						broken.push(`${label(route)}: its path has no :${mark.param}`);
				}
				if (mark.how === 'named' && mark.from === 'params' && !route.path.split('/').includes(`:${mark.field}`))
					broken.push(`${label(route)}: its path has no :${mark.field}`);
			}
			// A route cannot be both bound to a location and not.
			const marks = route.marks ?? [];
			if (marks.some((mark) => mark.how === 'free') && marks.some((mark) => mark.how !== 'free'))
				broken.push(`${label(route)}: marked not place-bound and place-bound at once`);
		}

		// For the report and the reviewers: every route with its marks, written only when asked for.
		const dump = process.env['PLACE_MARKS_DUMP'];
		if (dump)
			writeFileSync(
				dump,
				JSON.stringify(
					admin.map(({ file, controller, handler, verb, path, permissions, marks }) => ({
						file,
						controller,
						handler,
						verb,
						path,
						permissions,
						marks,
					})),
					null,
					'\t',
				),
			);

		expect(broken).toEqual([]);
		expect(unmarked).toEqual([]);
	}, 240_000);
});
