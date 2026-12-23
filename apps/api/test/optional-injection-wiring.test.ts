import { describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module';
import { loadConfig } from '../src/config/app-config';

/**
 * Every optional dependency Nest is asked for must name what it wants.
 *
 * A constructor parameter typed `SomeService | null` (or `Pick<SomeService, …>`) is recorded by TypeScript as plain
 * `Object`. Without `@Inject(SomeService)` Nest cannot find it, and with `@Optional()` it passes null instead of
 * failing to start, so the feature silently does nothing in the running app while every hand-built unit test passes.
 * That hid the consent brief's services on 23 Dec 2026 (sign-up saved no terms row or offers; activation answered
 * 500), and order routing on 25 Nov 2026. This walks every module, controller and provider the app is built from.
 */

type Class = abstract new (...args: never[]) => unknown;

/**
 * Optional parameters still waiting for their `@Inject`, each with its reason. A class listed here that is fixed
 * fails the last case, so the list cannot go stale.
 */
const WAITING: Readonly<Record<string, string>> = {
	// Being changed by the offer-SMS-hours build (23 Dec 2026), which adds @Inject(MarketingConsentService) there.
	EventMessenger: 'consents: MarketingConsentService | null',
};

function isClass(value: unknown): value is Class {
	return typeof value === 'function' && /^class[\s{]/.test(Function.prototype.toString.call(value));
}

/** The class a module entry stands for: a class, `{ useClass }`, a dynamic module, or a `forwardRef`. */
function classOf(entry: unknown): Class | null {
	if (isClass(entry)) return entry;
	if (typeof entry !== 'object' || entry === null) return null;
	const record = entry as { useClass?: unknown; forwardRef?: () => unknown };
	if (isClass(record.useClass)) return record.useClass;
	if (typeof record.forwardRef === 'function') return classOf(record.forwardRef());
	return null;
}

/** Every class Nest builds for the app: modules, controllers and class providers, followed through imports. */
function appClasses(root: unknown): Set<Class> {
	const found = new Set<Class>();
	const modules = new Set<unknown>();
	const visit = (entry: unknown): void => {
		const resolved =
			typeof entry === 'object' && entry !== null && 'forwardRef' in entry
				? (entry as { forwardRef: () => unknown }).forwardRef()
				: entry;
		if (resolved === null || resolved === undefined || modules.has(resolved)) return;
		modules.add(resolved);
		const dynamic =
			typeof resolved === 'object'
				? (resolved as { module?: Class; imports?: unknown[]; providers?: unknown[] })
				: null;
		const moduleClass = dynamic?.module ?? (isClass(resolved) ? resolved : null);
		if (!moduleClass) return;
		found.add(moduleClass);
		const listed = (key: string): unknown[] =>
			(Reflect.getMetadata(key, moduleClass) as unknown[] | undefined) ?? [];
		for (const item of [...listed('controllers'), ...listed('providers'), ...(dynamic?.providers ?? [])]) {
			const cls = classOf(item);
			if (cls) found.add(cls);
		}
		for (const imported of [...listed('imports'), ...(dynamic?.imports ?? [])]) visit(imported);
	};
	visit(root);
	return found;
}

/** `Class#index` for each optional parameter whose token Nest would read as plain Object (so: null). */
function unnamedOptionals(classes: Iterable<Class>): string[] {
	const out: string[] = [];
	for (const cls of classes) {
		const optional = (Reflect.getMetadata('optional:paramtypes', cls) as number[] | undefined) ?? [];
		if (!optional.length) continue;
		const design = (Reflect.getMetadata('design:paramtypes', cls) as unknown[] | undefined) ?? [];
		const declared = (Reflect.getMetadata('self:paramtypes', cls) as { index: number; param: unknown }[]) ?? [];
		for (const index of optional) {
			const token = declared.find((row) => row.index === index)?.param ?? design[index];
			if (token === undefined || token === Object) out.push(`${cls.name}#${index}`);
		}
	}
	return out.sort();
}

describe('optional dependencies name their injection token', () => {
	const config = loadConfig({
		JWT_ACCESS_SECRET: 'a'.repeat(32),
		JWT_REFRESH_SECRET: 'b'.repeat(32),
		CSRF_SECRET: 'c'.repeat(32),
	});
	const classes = appClasses(AppModule.forRoot(config, { background: true }));

	it('reads the constructor types TypeScript records (otherwise this check would see nothing)', () => {
		expect(classes.size).toBeGreaterThan(50);
		const typed = [...classes].filter((cls) => Reflect.getMetadata('design:paramtypes', cls));
		expect(typed.length).toBeGreaterThan(50);
	});

	it('finds a `Service | null` parameter without @Inject, and passes one with it', () => {
		const Optional = 'optional:paramtypes';
		class Dependency {}
		class Bare {}
		Reflect.defineMetadata(Optional, [0], Bare);
		Reflect.defineMetadata('design:paramtypes', [Object], Bare);
		class Named {}
		Reflect.defineMetadata(Optional, [0], Named);
		Reflect.defineMetadata('design:paramtypes', [Object], Named);
		Reflect.defineMetadata('self:paramtypes', [{ index: 0, param: Dependency }], Named);
		expect(unnamedOptionals([Bare, Named])).toEqual(['Bare#0']);
		expect(classOf({ forwardRef: () => Dependency })).toBe(Dependency);
		expect(classOf({ provide: 'TOKEN', useValue: 1 })).toBeNull();
		expect(classOf('TOKEN')).toBeNull();
	});

	it('has none in the app, apart from the ones waiting with a reason', () => {
		const unnamed = unnamedOptionals(classes).filter((row) => !Object.hasOwn(WAITING, row.split('#')[0] ?? ''));
		expect(unnamed).toEqual([]);
	});

	it('lists only classes that still wait', () => {
		const still = new Set(unnamedOptionals(classes).map((row) => row.split('#')[0]));
		for (const name of Object.keys(WAITING))
			expect(still.has(name), `${name} is fixed: remove it from WAITING`).toBe(true);
	});
});
