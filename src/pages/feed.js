import rss from '@astrojs/rss';
import { getCollection } from 'astro:content';
import { SITE_TITLE, SITE_DESCRIPTION } from '../consts';

export async function GET(context) {
	const posts = (await getCollection('blog'))
		.filter((post) => post.data.draft !== true)
		.sort((a, b) => b.data.date.getTime() - a.data.date.getTime());

	return rss({
		title: SITE_TITLE,
		description: SITE_DESCRIPTION,
		site: context.site,
		items: posts.map((post) => ({
			title: post.data.title,
			pubDate: post.data.date,
			description: post.data.encrypted
				? '加密文章，请前往网页输入密码查看。'
				: post.data.description,
			link: `/archives/${post.id}/`,
		})),
	});
}
