import { BROWSER_HEADERS, fetchPage } from './http';

// FxTwitter (https://docs.fxembed.com/api/introduction/) serves X as JSON with no
// API key. Only its post endpoints are dependable: timelines often fail and
// search is unavailable, so other X pages go through a URL rewrite instead.
const API = 'https://api.fxtwitter.com/2';

export const X_HOSTS: readonly string[] = ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'];

const POST_PATH = /^\/(?:\w+|i\/web)\/(?:status|article)\/(\d+)(?:\/(?:photo|video)\/\d+)?\/?$/;

interface Post {
	type: 'status';
	id: string;
	text: string;
	created_timestamp: number;
	author: { name: string; screen_name: string };
	replying_to: { screen_name: string } | null;
	media: { all?: { type: 'photo' | 'gif' | 'video'; url: string; altText?: string }[] };
	poll?: { choices: { label: string; percentage: number }[]; total_votes: number; time_left_en: string };
	card?: { url: string; title?: string };
	quote?: Post | Tombstone;
	community_note: { text: string } | null;
	article?: Article;
	replies: number;
	reposts: number;
	quotes: number;
	likes: number;
	bookmarks: number | null;
	views: number | null;
}

/** Stands in for a deleted or otherwise unavailable post. */
interface Tombstone {
	type: 'tombstone';
	id: string;
	message: string;
}

/** A long-form article in Draft.js's raw format, with an empty body when merely quoted or listed. */
interface Article {
	title: string;
	preview_text: string;
	cover_media: { media_info?: ArticleMedia };
	media_entities: { media_id: string; media_info: ArticleMedia }[];
	content: { blocks: ArticleBlock[]; entityMap: { key: string; value: ArticleEntity }[] };
}

type ArticleMedia =
	| { __typename: 'ApiImage'; original_img_url: string; alt_text?: string }
	| { __typename: 'ApiVideo' | 'ApiGif'; variants: { content_type: string; url: string }[] };

/** Counted in code points, unlike JavaScript string indices. */
interface TextRange {
	offset: number;
	length: number;
}

interface ArticleBlock {
	type: string;
	text: string;
	inlineStyleRanges: (TextRange & { style: string })[];
	entityRanges: (TextRange & { key: number })[];
}

type ArticleEntity =
	| { type: 'LINK'; data: { url: string } }
	| { type: 'MEDIA'; data: { caption?: string; mediaItems: { mediaId: string }[] } }
	| { type: 'MARKDOWN'; data: { markdown: string } }
	| { type: 'TWEET'; data: { tweetId: string } }
	| { type: 'DIVIDER' | 'TWEMOJI' };

const BLOCK_PREFIXES: Record<string, string> = {
	'header-one': '# ',
	'header-two': '## ',
	'header-three': '### ',
	'unordered-list-item': '- ',
	'ordered-list-item': '1. ',
};

const STYLE_MARKS: Record<string, string> = { Bold: '**', Italic: '*', Strikethrough: '~~' };

const STATS = ['replies', 'reposts', 'quotes', 'likes', 'bookmarks', 'views'] as const;

function blockquote(markdown: string): string {
	return markdown.replace(/^/gm, '> ');
}

function renderArticleMedia(media: ArticleMedia): string {
	if (media.__typename === 'ApiImage') return `![${media.alt_text ?? ''}](${media.original_img_url})`;
	return `[Video](${media.variants.find((variant) => variant.content_type === 'video/mp4')?.url})`;
}

function renderEmbed(entity: ArticleEntity, article: Article): string {
	switch (entity.type) {
		case 'LINK':
			return entity.data.url;
		case 'MEDIA': {
			const ids = entity.data.mediaItems.map((item) => item.mediaId);
			const media = article.media_entities.filter((candidate) => ids.includes(candidate.media_id));
			return [...media.map((item) => renderArticleMedia(item.media_info)), entity.data.caption].filter(Boolean).join('\n\n');
		}
		case 'MARKDOWN':
			return entity.data.markdown;
		case 'TWEET':
			return `[Embedded post](/i/status/${entity.data.tweetId})`;
		case 'DIVIDER':
			return '---';
		case 'TWEMOJI':
			return '';
	}
}

function renderBlock(block: ArticleBlock, article: Article): string {
	const entities = new Map(article.content.entityMap.map(({ key, value }) => [key, value]));
	const marks: (TextRange & { open: string; close: string })[] = [];
	const embeds: string[] = [];
	for (const { key, offset, length } of block.entityRanges) {
		const entity = entities.get(String(key));
		if (!entity) continue;
		if (block.type === 'atomic') embeds.push(renderEmbed(entity, article));
		else if (entity.type === 'LINK') marks.push({ offset, length, open: '[', close: `](${entity.data.url})` });
	}
	if (block.type === 'atomic') return embeds.join('\n\n');

	for (const { style, offset, length } of block.inlineStyleRanges) {
		const mark = STYLE_MARKS[style] ?? '';
		marks.push({ offset, length, open: mark, close: mark });
	}
	// Shortest first, so that marks sharing an end nest.
	marks.sort((a, b) => a.length - b.length);
	const chars = [...block.text];
	for (const { offset, length, open, close } of marks) {
		chars[offset] = open + chars[offset];
		chars[offset + length - 1] += close;
	}
	const text = chars.join('');
	return block.type === 'blockquote' ? blockquote(text) : (BLOCK_PREFIXES[block.type] ?? '') + text;
}

function renderArticle(article: Article): string {
	const { title, preview_text, cover_media, content } = article;
	const cover = cover_media.media_info && renderArticleMedia(cover_media.media_info);
	const body = content.blocks.length > 0 ? content.blocks.map((block) => renderBlock(block, article)) : [preview_text];
	return [`# ${title}`, cover, ...body].filter(Boolean).join('\n\n');
}

function renderPost(post: Post | Tombstone): string {
	if (post.type === 'tombstone') return post.message;

	const { author, replying_to, media, poll, card, quote, community_note } = post;
	const time = new Date(post.created_timestamp * 1000).toISOString().slice(0, 16).replace('T', ' ');
	const byline = `**${author.name}** (@${author.screen_name}) · [${time} UTC](/${author.screen_name}/status/${post.id})`;
	return [
		replying_to ? `${byline} · replying to @${replying_to.screen_name}` : byline,
		post.article ? renderArticle(post.article) : post.text,
		...(media.all ?? []).map(({ type, url, altText }) => (type === 'photo' ? `![${altText ?? ''}](${url})` : `[${type}](${url})`)),
		poll &&
			[
				...poll.choices.map(({ label, percentage }) => `- ${label}: ${percentage}%`),
				`- ${poll.total_votes} votes, ${poll.time_left_en}`,
			].join('\n'),
		card?.title && `[${card.title}](${card.url})`,
		quote && blockquote(renderPost(quote)),
		community_note && blockquote(`Community note: ${community_note.text}`),
		STATS.filter((stat) => post[stat])
			.map((stat) => `${post[stat]} ${stat}`)
			.join(' · '),
	]
		.filter(Boolean)
		.join('\n\n');
}

async function fetchApi<T>(path: string, signal: AbortSignal): Promise<T> {
	const { body } = await fetchPage(`${API}/${path}`, BROWSER_HEADERS, signal);
	return JSON.parse(new TextDecoder().decode(body)) as T;
}

/** The ID of the post or article an X URL points to, if any. */
export function xPostId(url: string): string | undefined {
	const { hostname, pathname } = new URL(url);
	return X_HOSTS.includes(hostname) ? POST_PATH.exec(pathname)?.[1] : undefined;
}

/** Fetch what X's page for a post shows as Markdown: the thread around it, then the replies. */
export async function fetchXPost(id: string, signal: AbortSignal): Promise<string> {
	// The conversation holds the posts being replied to and the replies, but only
	// the thread is sure to hold the author's whole thread in order.
	const [conversation, { thread }] = await Promise.all([
		fetchApi<{ thread: (Post | Tombstone)[]; replies: (Post | Tombstone)[] }>(`conversation/${id}`, signal),
		fetchApi<{ thread: (Post | Tombstone)[] }>(`thread/${id}`, signal),
	]);
	const posts = new Map([...conversation.thread, ...thread].map((post) => [post.id, post]));
	const replies = conversation.replies.filter((reply) => !posts.has(reply.id));
	const sections = [...posts.values()].sort((a, b) => Number(BigInt(a.id) - BigInt(b.id))).map(renderPost);
	if (replies.length > 0) sections.push('# Replies', ...replies.map(renderPost));
	return sections.join('\n\n---\n\n');
}
