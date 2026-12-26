import type { Config } from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const config: Config = {
	title: 'Saha Textile Developer Portal',
	tagline: 'Private operating manual for the Saha Textile platform.',
	favicon: 'img/saha-textile-seal-180.png',
	// The hosted portal's address (Servers Anywhere brief B), behind Cloudflare Access over the whole host.
	url: 'https://docs.sahatextile.com',
	baseUrl: '/',
	// Every page carries <meta name="robots" content="noindex, nofollow">, beside the server's X-Robots-Tag header.
	// Defence in depth only: Access keeps the portal private.
	noIndex: true,
	organizationName: 'Kaizer-Systems',
	projectName: 'saha-textile',
	onBrokenLinks: 'throw',
	trailingSlash: false,
	markdown: {
		mermaid: true,
		hooks: {
			onBrokenMarkdownLinks: 'warn',
		},
	},
	i18n: {
		defaultLocale: 'en',
		locales: ['en'],
	},
	presets: [
		[
			'classic',
			{
				docs: {
					path: '../../docs',
					routeBasePath: '/',
					sidebarPath: './sidebars.ts',
					editUrl: undefined,
					showLastUpdateAuthor: true,
					showLastUpdateTime: true,
				},
				blog: false,
				theme: {
					customCss: [
						require.resolve('@fontsource-variable/inter/index.css'),
						require.resolve('@fontsource-variable/jetbrains-mono/index.css'),
						'./src/css/nextgen-theme.css',
						'./src/css/custom.css',
					],
				},
				sitemap: false,
			} satisfies Preset.Options,
		],
	],
	headTags: [
		{
			// The sign-in ends on the dark canvas; cover the page from its first paint so it never
			// shows bare before the arrival iris opens it. The cover lifts itself after 3 s regardless.
			tagName: 'script',
			attributes: {},
			innerHTML:
				"try{if(sessionStorage.getItem('saha_textile_developer_portal_arrival')==='granted'){var d=document.documentElement;d.setAttribute('data-portal-arrival','pending');setTimeout(function(){d.removeAttribute('data-portal-arrival')},3000)}}catch(e){}",
		},
	],
	plugins: ['./plugins/portal-data', './plugins/portal-search', './plugins/ca-questionnaire'],
	// Where the live CA questionnaire reaches the portal service: /live/ on the portal's own host. A dev server on
	// another port sets PORTAL_ANSWERS_BASE to the program's own address (it allows that one origin).
	customFields: { caAnswersBase: process.env.PORTAL_ANSWERS_BASE ?? '/live' },
	themes: ['@docusaurus/theme-mermaid'],
	themeConfig: {
		image: 'img/social-card.png',
		colorMode: {
			defaultMode: 'dark',
			disableSwitch: false,
			respectPrefersColorScheme: false,
		},
		docs: {
			sidebar: {
				hideable: false,
				autoCollapseCategories: false,
			},
		},
		navbar: {
			title: 'Saha Textile',
			logo: {
				alt: 'Saha Textile',
				src: 'img/saha-textile-seal.png',
			},
			items: [
				{
					to: '/',
					label: 'Home',
					position: 'left',
					exact: true,
				},
				{
					to: '/mission-control',
					label: 'Mission Control',
					position: 'left',
				},
				{
					to: '/getting-started/choose-your-path',
					position: 'left',
					label: 'Start here',
				},
				{
					to: '/architecture/system-overview',
					position: 'left',
					label: 'Architecture',
				},
				{
					to: '/business-flows/overview',
					position: 'left',
					label: 'Journeys',
				},
				{
					to: '/backend/overview',
					position: 'left',
					label: 'Backend',
				},
				{
					to: '/operations/overview',
					position: 'left',
					label: 'Operations',
				},
				{
					to: '/decisions/developer-portal-now',
					label: 'ADRs',
					position: 'left',
				},
				{
					label: 'Tools',
					position: 'right',
					items: [
						{
							label: 'Angular Storybook',
							to: '/tools/storybook',
						},
						{
							label: 'TypeScript reference',
							to: '/tools/typedoc',
						},
						{ label: 'Scalar API reference', to: '/tools/scalar' },
						{ label: 'MongoDB catalogue', to: '/tools/database-catalogue' },
						{ label: 'Runtime guide', to: '/tooling/generated-surfaces-and-runtime' },
					],
				},
				{
					type: 'custom-liveContext' as 'default',
					label: 'LIVE',
					position: 'right',
				},
			],
		},
		footer: {
			style: 'dark',
			links: [
				{
					title: 'Start',
					items: [
						{ label: 'Choose your path', to: '/getting-started/choose-your-path' },
						{ label: 'Local development', to: '/getting-started/local-development' },
					],
				},
				{
					title: 'Build',
					items: [
						{ label: 'Architecture', to: '/architecture/system-overview' },
						{ label: 'Business journeys', to: '/business-flows/overview' },
						{ label: 'Backend atlas', to: '/backend/overview' },
						{ label: 'API', to: '/api/overview' },
						{ label: 'Database', to: '/database/overview' },
						{ label: 'Generated tools', to: '/tooling/generated-surfaces-and-runtime' },
					],
				},
				{
					title: 'Operate',
					items: [
						{ label: 'Deployment', to: '/deployment/overview' },
						{ label: 'Operations', to: '/operations/overview' },
						{ label: 'Troubleshooting', to: '/troubleshooting/overview' },
					],
				},
				{
					title: 'Govern',
					items: [
						{ label: 'Status model', to: '/governance/status-model' },
						{ label: 'Documentation standard', to: '/governance/contribution-standard' },
					],
				},
			],
			copyright: `Copyright © ${new Date().toLocaleDateString('en-GB', { year: 'numeric', timeZone: 'Asia/Kolkata' })} Saha Textile. Private engineering system.`,
		},
		prism: {
			theme: require('prism-react-renderer').themes.github,
			darkTheme: require('prism-react-renderer').themes.dracula,
		},
		mermaid: {
			theme: { light: 'neutral', dark: 'dark' },
			// NEXT-GEN-UI: bigger, on-brand, roomier diagrams. useMaxWidth lets them
			// scale to the (now wider) content column; extra spacing keeps text
			// legible. Living styling (accent edges, glow, flow animation) is in
			// custom.css under the "Living mermaid diagrams" block.
			options: {
				fontFamily: "'Inter Variable', Inter, ui-sans-serif, system-ui, -apple-system, sans-serif",
				flowchart: { curve: 'basis', nodeSpacing: 55, rankSpacing: 64, padding: 16, useMaxWidth: true },
				sequence: { useMaxWidth: true, wrap: true, width: 180, actorMargin: 60, boxMargin: 12 },
			},
		},
	} satisfies Preset.ThemeConfig,
};

export default config;
