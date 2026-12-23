import { Routes } from '@angular/router';

import { asks } from '@core/guards/permission.guard';

import { Blog } from './blog';
import { BlogCategory } from './category/blog-category/blog-category';
import { EditBlogCategory } from './category/edit-blog-category/edit-blog-category';
import { CreateBlog } from './create-blog/create-blog';
import { EditBlog } from './edit-blog/edit-blog';
import { BlogTag } from './tag/blog-tag/blog-tag';
import { CreateBlogTag } from './tag/create-blog-tag/create-blog-tag';
import { EditBlogTag } from './tag/edit-blog-tag/edit-blog-tag';

export default [
	{
		path: '',
		component: Blog,
	},
	{
		path: 'create',
		data: asks('blog.create'),
		component: CreateBlog,
	},
	{
		path: 'edit/:id',
		data: asks('blog.edit'),
		component: EditBlog,
	},
	{
		path: 'category',
		// Product and blog categories share one permission, and so do the tags below.
		data: asks('category.index'),
		component: BlogCategory,
	},
	{
		path: 'category/edit/:id',
		data: asks('category.edit'),
		component: EditBlogCategory,
	},
	{
		path: 'tag',
		data: asks('tag.index'),
		component: BlogTag,
	},
	{
		path: 'tag/create',
		data: asks('tag.create'),
		component: CreateBlogTag,
	},
	{
		path: 'tag/edit/:id',
		data: asks('tag.edit'),
		component: EditBlogTag,
	},
] as Routes;
