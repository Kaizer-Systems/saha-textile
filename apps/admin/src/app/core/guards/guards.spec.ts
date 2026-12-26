import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';

import { describe, expect, it, vi } from 'vitest';

import { AuthStore } from '@core/state/auth.store';
import { MenuStore } from '@core/state/menu.store';
import { NavService } from '@data-access/services/nav.service';

import { AuthGuard } from './auth.guard';
import { PermissionGuard, SIGNED_IN, asks, asksEvery } from './permission.guard';

const setup = (signedIn: boolean, permissions: string[] = []) => {
	const router = { createUrlTree: vi.fn(() => 'login'), navigate: vi.fn() };
	const menu = { loadBadges: vi.fn() };
	const nav = { sidebarLoading: true };
	TestBed.resetTestingModule();
	TestBed.configureTestingModule({
		providers: [
			{ provide: Router, useValue: router },
			{ provide: MenuStore, useValue: menu },
			{ provide: NavService, useValue: nav },
			{ provide: AuthStore, useValue: { isAuthenticated: signal(signedIn), permissions: signal(permissions) } },
		],
	});
	return { router, menu, nav };
};

describe('AuthGuard', () => {
	it('sends a guest to log in', () => {
		setup(false);
		const guard = TestBed.inject(AuthGuard);
		expect(guard.canActivate()).toBe('login');
		expect(guard.canActivateChild()).toBe('login');
	});

	it('lets an operator in and loads the sidebar once', () => {
		const { menu, nav } = setup(true);
		const guard = TestBed.inject(AuthGuard);
		expect(guard.canActivate()).toBe(true);
		expect(guard.canActivateChild()).toBe(true);
		expect(menu.loadBadges).toHaveBeenCalledOnce();
		expect(nav.sidebarLoading).toBe(false);
	});
});

describe('PermissionGuard', () => {
	const open = (route: unknown, permissions: string[] = [], signedIn = true) => {
		const { router } = setup(signedIn, permissions);
		router.createUrlTree.mockReturnValue('no access');
		const guard = TestBed.inject(PermissionGuard);
		return { guard, router, own: guard.canActivate(route as never) };
	};
	const own = (permission: unknown, permissions: string[] = [], signedIn = true) =>
		open({ data: { permission } }, permissions, signedIn).own;

	it('shows the No access page for a page that asks for nothing, so one added without a permission is noticed', () => {
		const { own: answer, router } = open({ data: {} }, ['a']);
		expect(answer).toBe('no access');
		expect(router.createUrlTree).toHaveBeenCalledWith(['/error/403']);
		expect([
			open({}).own,
			own(7, ['7']),
			own([], ['a']),
			own({ every: [] }, ['a']),
			own({ every: 'a' }, ['a']),
		]).toEqual(['no access', 'no access', 'no access', 'no access', 'no access']);
	});

	it('passes on the one permission asked, on any one of a list, and on every one where all are asked', () => {
		expect([own('a', ['a']), own('a', ['b'])]).toEqual([true, 'no access']);
		expect([own(['a', 'b'], ['b']), own(['a', 'b'], ['c'])]).toEqual([true, 'no access']);
		expect([own(asksEvery('order.index', 'order.edit').permission, ['order.index', 'order.edit'])]).toEqual([true]);
		expect(own(asksEvery('order.index', 'order.edit').permission, ['order.index'])).toBe('no access');
		expect(asks('order.index')).toEqual({ permission: 'order.index' });
	});

	it('opens a page for everyone signed in to anyone signed in', () => {
		expect([own(SIGNED_IN), own(SIGNED_IN, [], false)]).toEqual([true, 'no access']);
	});

	it('on the shell asks each page below it, and passes a route that only groups others', () => {
		const { guard } = open({ data: {} });
		const child = (route: object) => guard.canActivateChild(route as never);
		expect(child({ component: null, routeConfig: null, data: {} })).toBe(true);
		expect(child({ component: null, routeConfig: { children: [] }, data: { permission: 'a' } })).toBe(true);
		expect(child({ component: class {}, routeConfig: {}, data: {} })).toBe('no access');
		expect(child({ component: null, routeConfig: { loadComponent: () => null }, data: {} })).toBe('no access');
	});
});
