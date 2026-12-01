import { describe, expect, it } from 'vitest';

import { loaderArt } from './loader-art';

const loader = (
	id: string,
	screens: Array<'currency_change' | 'page_change' | 'account' | 'cart'>,
	isDefault = false,
) => ({
	id,
	light: `https://cdn.test/${id}-light.svg`,
	dark: `https://cdn.test/${id}-dark.svg`,
	screens,
	isDefault,
});

describe('loaderArt', () => {
	it('plays the page change’s own loader, else the default, the dark file in dark mode, else none', () => {
		const loaders = [loader('quick', [], true), loader('loom', ['page_change'])];
		expect(loaderArt(loaders, 'page_change', false)).toBe('https://cdn.test/loom-light.svg');
		expect(loaderArt(loaders, 'cart', true)).toBe('https://cdn.test/quick-dark.svg');
		expect(loaderArt([loader('loom', ['cart'])], 'page_change', false)).toBeNull();
	});
});
