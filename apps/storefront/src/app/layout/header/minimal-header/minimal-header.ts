import { isPlatformBrowser } from '@angular/common';
import { Component, ElementRef, HostListener, PLATFORM_ID, inject, input, viewChild } from '@angular/core';

import { TranslocoModule } from '@jsverse/transloco';

import { ThemeModeStore } from '@core/brand/theme-mode';
import { ShopEvents } from '@core/events/shop-events';
import { ISiteConfig } from '@data-access/interfaces/site-config.interface';
import { Button } from '@shared/ui/button/button';
import { Menu } from '@shared/ui/menu/menu';

import { Cart } from '../widgets/cart/cart';
import { Logo } from '../widgets/logo/logo';
import { Mode } from '../widgets/mode/mode';
import { MyAccount } from '../widgets/my-account/my-account';
import { NavbarMenuButton } from '../widgets/navbar-menu-button/navbar-menu-button';
import { Notice } from '../widgets/notice/notice';
import { Search } from '../widgets/search/search';
import { Topbar } from '../widgets/topbar/topbar';
import { Wishlist } from '../widgets/wishlist/wishlist';

@Component({
	selector: 'app-minimal-header',
	templateUrl: './minimal-header.html',
	styleUrls: ['./minimal-header.scss'],
	imports: [
		Topbar,
		NavbarMenuButton,
		Logo,
		Mode,
		Button,
		Menu,
		Search,
		Wishlist,
		Cart,
		MyAccount,
		Notice,
		TranslocoModule,
	],
})
export class MinimalHeader {
	private platformId = inject<Object>(PLATFORM_ID);
	readonly events = inject(ShopEvents);
	readonly themeMode = inject(ThemeModeStore);

	// TODO: Skipped for migration because:
	//  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
	//  and migrating would break narrowing currently.
	readonly data = input<ISiteConfig | null>();
	readonly sticky = input<boolean | number>(); // Default false

	public stick: boolean = false;
	/** The header's height before its bar was fixed to the screen; kept, so nothing under the header moves. */
	room: number | null = null;
	private readonly bar = viewChild<ElementRef<HTMLElement>>('bar');
	public active: boolean = false;

	// @HostListener Decorator
	@HostListener('window:scroll', [])
	onWindowScroll() {
		if (isPlatformBrowser(this.platformId)) {
			let number = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
			const stick = number >= 150 && window.innerWidth > 400;
			if (stick && !this.stick) this.room = this.bar()?.nativeElement.getBoundingClientRect().height ?? null;
			this.stick = stick;
		}
	}

	toggle(val: boolean) {
		this.active = val;
	}
}
