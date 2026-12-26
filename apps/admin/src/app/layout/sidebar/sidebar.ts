import { isPlatformBrowser, NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, input, PLATFORM_ID } from '@angular/core';
import { type IsActiveMatchOptions, NavigationEnd, Router, RouterModule } from '@angular/router';

import { TranslocoModule } from '@jsverse/transloco';

import { injectBrandQuery } from '@core/brand/brand.gateway';
import { AuthStore } from '@core/state/auth.store';
import { MenuStore } from '@core/state/menu.store';
import { IMenu } from '@data-access/interfaces/menu.interface';
import { NavService } from '@data-access/services/nav.service';
import { HasPermissionDirective } from '@shared/directives/has-permission.directive';
import { injectLocationReach } from '@shared/util/location-reach';

/**
 * The menu entry a page address belongs to, with the groups above it (top first): the entry whose path is the whole
 * address or its longest leading part, so /insights/deep finds Insights › Deep dive and /accounts/vouchers/drafts finds
 * Accounts › Vouchers. The query and the fragment do not count (Insights keeps its dates there). Empty when none fits.
 */
export function menuTrail(menus: readonly IMenu[], url: string): IMenu[] {
	const path = url.split(/[?#]/)[0] as string;
	let best: IMenu[] = [];
	let bestLength = 0;
	const walk = (items: readonly IMenu[], trail: IMenu[]): void => {
		for (const item of items) {
			const here = [...trail, item];
			const own = item.path;
			if (own && own.length > bestLength && (path === own || path.startsWith(`${own}/`))) {
				best = here;
				bestLength = own.length;
			}
			if (item.children) walk(item.children, here);
		}
	};
	walk(menus, []);
	return best;
}

@Component({
	selector: 'app-sidebar',
	templateUrl: './sidebar.html',
	styleUrls: ['./sidebar.scss'],
	imports: [RouterModule, NgTemplateOutlet, HasPermissionDirective, TranslocoModule],
})
export class Sidebar {
	navServices = inject(NavService);
	private platformId = inject<Object>(PLATFORM_ID);
	private router = inject(Router);
	private menuStore = inject(MenuStore);
	private authStore = inject(AuthStore);
	private reach = injectLocationReach();

	readonly class = input<string>('');

	readonly brand = injectBrandQuery();
	/** The admin's logos: its own from the Brand Kit, else the shop's (resolved by the API). */
	readonly logos = computed(() => this.brand.data()?.admin);
	readonly menu = this.menuStore.menu;

	public item: IMenu;
	public menuItems: IMenu[] = [];
	public sidebarTitleKey: string = 'sidebar';
	/** An entry is marked on its own page, whatever the page keeps in its query (Insights' dates, a list's page). */
	readonly activeMatch: IsActiveMatchOptions = {
		paths: 'exact',
		queryParams: 'ignored',
		matrixParams: 'ignored',
		fragment: 'ignored',
	};

	constructor() {
		this.menuItems = this.menuStore.menu();
		void this.router.events.subscribe((event) => {
			if (event instanceof NavigationEnd) {
				// The group holding the page stays open and the page's entry is marked (brief "Dropdowns, alerts and
				// screen polish", ins-menu): the whole path counts, not only its first part.
				this.menuItems.forEach((menu: IMenu) => this.clearActive(menu));
				for (const item of menuTrail(this.menuItems, event.urlAfterRedirects)) item.active = true;
			}
		});
	}

	/** Clears a row and every child, so a page left behind stays unhighlighted. */
	private clearActive(menu: IMenu) {
		menu.active = false;
		menu.children?.forEach((child: IMenu) => this.clearActive(child));
	}

	/**
	 * A page of whole-company figures (`every_location`) is listed only for someone who sees every location; a
	 * group is listed while at least one of its pages is. The server refuses such a page to anyone else.
	 */
	withinReach(menu: IMenu): boolean {
		if (menu.children?.length) return menu.children.some((child) => this.withinReach(child));
		return !menu.every_location || this.reach.seesEvery();
	}

	/** Parent row: show if the operator holds ANY of the listed codes. */
	hasMainLevelMenuPermission(acl_permission?: string[]) {
		if (!acl_permission?.length) return true;
		const permissions = this.authStore.permissions();
		return acl_permission.some((action) => permissions.includes(action));
	}

	sidebarToggle() {
		this.navServices.collapseSidebar = !this.navServices.collapseSidebar;
	}

	onItemSelected(item: IMenu, onRoute: boolean = false) {
		this.menuItems.forEach((menu: IMenu) => {
			this.deActiveAllMenu(menu, item);
		});
		if (!onRoute) item.active = !item.active;
	}

	activeMenuRecursive(menu: IMenu, url: string, item?: IMenu) {
		if (menu && menu.path && menu.path == (url.charAt(0) !== '/' ? '/' + url : url)) {
			if (item) {
				item.active = true;
				this.onItemSelected(item, true);
			}
			menu.active = true;
		}
		if (menu?.children?.length) {
			menu?.children.forEach((child: IMenu) => {
				this.activeMenuRecursive(child, url.charAt(0) !== '/' ? '/' + url : url.toString(), menu);
			});
		}
	}

	deActiveAllMenu(menu: IMenu, item: IMenu) {
		if (menu && menu.active && menu.id != item.id) {
			menu.active = false;
		}
		if (menu?.children?.length) {
			menu?.children.forEach((child: IMenu) => {
				this.deActiveAllMenu(child, item);
			});
		}
	}

	closeSidebar() {
		if (isPlatformBrowser(this.platformId) && window.innerWidth < 992) {
			this.navServices.collapseSidebar = true;
		}
	}
}
