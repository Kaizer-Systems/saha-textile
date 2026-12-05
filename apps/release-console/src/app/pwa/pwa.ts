import { DOCUMENT, Injectable, computed, inject, signal } from '@angular/core';

/** Where the console runs, for the way to install it (Servers Anywhere brief D4's "Install as an app" column). */
export type Platform = 'ios' | 'android' | 'mac' | 'windows' | 'linux';

/** How to install the console on each platform, word for word from brief D4 (P12 for iPhone and iPad). */
export const HOW_TO_INSTALL: Record<Platform, string> = {
	ios: 'Safari › Share › Add to Home Screen › Open as Web App.',
	android: 'Chrome › Install app.',
	mac: 'Safari › File › Add to Dock, or Chrome › Install.',
	windows: 'Edge or Chrome › Install.',
	linux: 'Chrome › Install.',
};

/** The platform a browser runs on. An iPad asks for the desktop site as a Mac with a touch screen. */
export function platformOf(userAgent: string, touchPoints: number): Platform {
	if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && touchPoints > 1)) return 'ios';
	if (/Android/.test(userAgent)) return 'android';
	if (/Macintosh/.test(userAgent)) return 'mac';
	if (/Windows/.test(userAgent)) return 'windows';
	return 'linux';
}

/** The ways an installed web app opens: in its own window, full screen or with a slim bar. */
const INSTALLED = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].map(
	(mode) => `(display-mode: ${mode})`,
);

/** What the console reads of the browser: the Badging API and Safari's own flag for a Home Screen app, where it has them. */
interface AppNavigator {
	userAgent?: string;
	maxTouchPoints?: number;
	standalone?: boolean;
	setAppBadge?: (count: number) => Promise<void>;
	clearAppBadge?: () => Promise<void>;
	serviceWorker?: { register(url: string, options: { scope: string }): Promise<unknown> };
}

/**
 * The console as an installable app (brief C4, D3; P12): it registers the service worker (production builds only:
 * Vite's development server has no `sw.js`), knows whether it is already installed and whether this browser can
 * install it, and keeps the app icon's count (the P12 badge).
 */
@Injectable({ providedIn: 'root' })
export class Pwa {
	private readonly doc = inject(DOCUMENT);
	private readonly nav: AppNavigator = this.doc.defaultView?.navigator ?? {};
	readonly platform = platformOf(this.nav.userAgent ?? '', this.nav.maxTouchPoints ?? 0);
	/** The console runs as an installed app: from the Home Screen, the Dock, the Start menu or an app window. */
	readonly installed = signal(false);
	/** Chrome or Edge said it can install the console here (it has its own Install item and button). */
	private readonly offered = signal(false);
	/**
	 * Whether to show the install card: not installed yet, and the browser can install it. Safari on an iPhone or iPad
	 * never says so itself, so there it shows until the console is on the Home Screen.
	 */
	readonly canInstall = computed(() => !this.installed() && (this.offered() || this.platform === 'ios'));
	/** The install route for this platform. */
	readonly how = HOW_TO_INSTALL[this.platform];

	/** Runs once, when the app starts. */
	start(production: boolean = import.meta.env.PROD): void {
		const win = this.doc.defaultView;
		if (!win) return;
		const query = typeof win.matchMedia === 'function' ? (q: string) => win.matchMedia(q).matches : () => false;
		this.installed.set(this.nav.standalone === true || INSTALLED.some(query));
		// Never `preventDefault()`: the browser keeps its own install button and bar.
		win.addEventListener('beforeinstallprompt', () => this.offered.set(true));
		win.addEventListener('appinstalled', () => this.installed.set(true));
		if (production && this.nav.serviceWorker)
			this.nav.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
	}

	/**
	 * The count on the app's icon: what needs the owner, as the bell and the Watch badge count it. Nothing is drawn at
	 * zero. Browsers without the Badging API, and an iPhone before alerts are allowed, simply have no count.
	 */
	badge(count: number): void {
		const set = count > 0 ? this.nav.setAppBadge?.bind(this.nav, count) : this.nav.clearAppBadge?.bind(this.nav);
		set?.().catch(() => undefined);
	}
}
