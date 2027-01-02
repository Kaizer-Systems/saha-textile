import { computed, signal } from '@angular/core';

import type {
	ApiBlogTerm,
	IBlog,
	IBlogModel,
} from '../../../../../storefront/src/app/data-access/interfaces/blog.interface';
import { blogPosts } from '../../../fixtures/storefront-blog';

const blogs = structuredClone(blogPosts);
const blogPage: IBlogModel = {
	data: blogs,
	total: blogs.length,
};

const idleQuery = {
	isFetching: signal(false),
	isPending: signal(false),
};

export function injectBlogsQuery() {
	return {
		...idleQuery,
		data: signal<IBlogModel | undefined>(blogPage),
	};
}

/** The posts of a row, by the shop's own rule: the chosen ones, or all when none is chosen. */
export function injectBlogRow(chosen: () => readonly string[] | null | undefined) {
	return {
		loading: idleQuery.isPending,
		posts: computed(() => {
			const ids = chosen() ?? [];
			return ids.length ? blogs.filter((post) => ids.includes(post.id)) : blogs;
		}),
	};
}

export function injectRecentBlogsQuery() {
	return {
		...idleQuery,
		data: signal<IBlog[] | undefined>(blogs),
	};
}

export function injectBlogBySlugQuery() {
	return {
		...idleQuery,
		data: signal<IBlog | undefined>(blogs[0]),
	};
}

export function injectBlogTermsQuery(kind: 'categories' | 'tags') {
	const terms: ApiBlogTerm[] =
		kind === 'categories'
			? [
					{ slug: 'saree-guides', name: 'Saree guides', count: 2 },
					{ slug: 'weddings-and-festivals', name: 'Weddings and festivals', count: 1 },
				]
			: [{ slug: 'banarasi', name: 'Banarasi', count: 1 }];
	return {
		...idleQuery,
		data: signal<ApiBlogTerm[] | undefined>(terms),
	};
}
