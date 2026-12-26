import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StorybookConfig } from '@storybook/angular';
import webpack from 'webpack';

process.env.STORYBOOK_DISABLE_TELEMETRY = '1';

const storybookRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(storybookRoot, '../..');

const applicationSourceRoots = {
	storefront: path.join(repositoryRoot, 'apps/storefront/src/app'),
	admin: path.join(repositoryRoot, 'apps/admin/src/app'),
} as const;

const applicationAliases = new Set(['core', 'data-access', 'features', 'layout', 'shared']);
const storybookStateShims = new Map([
	['@core/state/account.store', path.join(storybookRoot, 'src/type-shims/core/state/account.store.ts')],
	['@core/state/loader.store', path.join(storybookRoot, 'src/type-shims/core/state/loader.store.ts')],
	['@core/state/menu.store', path.join(storybookRoot, 'src/type-shims/core/state/menu.store.ts')],
	['@core/state/setting.store', path.join(storybookRoot, 'src/type-shims/core/state/setting.store.ts')],
	['@core/i18n/active-languages', path.join(storybookRoot, 'src/type-shims/core/i18n/active-languages.ts')],
	[
		'@core/interceptors/global-error-handler.interceptor',
		path.join(storybookRoot, 'src/type-shims/core/interceptors/global-error-handler.interceptor.ts'),
	],
	[
		'@data-access/queries/notification.queries',
		path.join(storybookRoot, 'src/type-shims/data-access/queries/notification.queries.ts'),
	],
	[
		'@data-access/queries/product.queries',
		path.join(storybookRoot, 'src/type-shims/data-access/queries/product.queries.ts'),
	],
	[
		'@data-access/queries/blog.queries',
		path.join(storybookRoot, 'src/type-shims/data-access/queries/blog.queries.ts'),
	],
	[
		'@data-access/queries/category.queries',
		path.join(storybookRoot, 'src/type-shims/data-access/queries/category.queries.ts'),
	],
]);
const { NormalModuleReplacementPlugin } = webpack;

function resolveApplicationAlias(resource: { context: string; request: string; contextInfo?: { issuer?: string } }) {
	const stateShim = storybookStateShims.get(resource.request);
	if (stateShim) {
		resource.request = stateShim;
		return;
	}

	const match = resource.request.match(/^@([^/]+)\/(.+)$/);
	if (!match || !applicationAliases.has(match[1])) {
		return;
	}

	const issuer = resource.contextInfo?.issuer ?? resource.context;
	const application = issuer.includes('/apps/admin/')
		? 'admin'
		: issuer.includes('/apps/storefront/')
			? 'storefront'
			: null;
	if (!application) {
		return;
	}

	resource.request = path.join(applicationSourceRoots[application], match[1], match[2]);
}

const config: StorybookConfig = {
	stories: ['../src/**/*.stories.@(ts|mdx)'],
	staticDirs: [
		{ from: '../.generated', to: '/portal-application-styles' },
		{ from: '../../storefront/public', to: '/' },
		{ from: '../../admin/public', to: '/admin-assets' },
		// Sample map files for the order globe's story: the continents, the countries and India's States.
		{ from: '../static/order-atlas-maps', to: '/order-atlas-maps' },
	],
	addons: ['@storybook/addon-docs'],
	framework: {
		name: '@storybook/angular',
		options: {},
	},
	core: {
		disableTelemetry: true,
	},
	// Paint the portal's dark canvas before Storybook's own styles arrive, so opening it from the
	// portal never flashes white.
	managerHead: (head) => `${head}<style>html,body,#root{background:#0f0f0f!important;color-scheme:dark}</style>`,
	// Storybook's own "preparing" cover is white, and the canvas takes the portal theme only when
	// the first story renders; both start dark instead (the toolbar's theme switch still applies).
	previewHead: (head) =>
		`${head}<script>document.documentElement.dataset.portalTheme='dark'</script><style>html,body{background:#0f0f0f;color-scheme:dark}.sb-preparing-story,.sb-preparing-docs{background-color:#0f0f0f!important}.sb-preparing-story>*,.sb-preparing-docs>*{opacity:.14}</style>`,
	webpackFinal: async (webpackConfig) => {
		webpackConfig.plugins = webpackConfig.plugins ?? [];
		webpackConfig.plugins.push(
			new NormalModuleReplacementPlugin(/^@(core|data-access|features|layout|shared)\//, resolveApplicationAlias),
		);
		// The calendars mark their words for it, so each app's main.ts loads it before anything is drawn. Here it is the
		// first of the entries: this package has no copy of its own, and an import for its effect alone is dropped.
		const calendarWords = path.join(repositoryRoot, 'apps/admin/node_modules/@angular/localize/fesm2022/init.mjs');
		webpackConfig.entry = [calendarWords, ...(webpackConfig.entry as string[])];
		webpackConfig.performance = {
			hints: 'warning',
			maxAssetSize: 5 * 1024 * 1024,
			maxEntrypointSize: 5 * 1024 * 1024,
		};
		return webpackConfig;
	},
};

export default config;
