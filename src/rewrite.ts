import { BROWSER_HEADERS, CURL_HEADERS } from './http';
import { X_HOSTS } from './x';

// Some sites serve JavaScript shells or block plain fetches but expose clean
// content at a sibling URL.
interface UrlRewrite {
	matches: (url: URL) => boolean;
	rewrite: (url: URL) => void;
	/** Headers the source must be fetched with, if not a browser's. */
	headers?: Record<string, string>;
}

function removeSuffix(value: string, suffix: string): string {
	return value.endsWith(suffix) ? value.slice(0, -suffix.length) : value;
}

const URL_REWRITES: readonly UrlRewrite[] = [
	{
		matches: (url) => url.hostname === 'developer.apple.com' && url.pathname.startsWith('/documentation/'),
		rewrite: (url) => {
			url.pathname = `/tutorials/data${removeSuffix(url.pathname, '/').toLowerCase()}.md`;
		},
	},
	{
		// Posts never get here: `fetchXPost` serves them.
		matches: (url) => X_HOSTS.includes(url.hostname),
		rewrite: (url) => {
			url.hostname = 'xcopy.uk';
		},
	},
	{
		// reddit.com 403s plain fetches; Redlib serves the same paths as clean
		// server-rendered HTML. old.reddit.com and non-HTML suffixes are kept as-is.
		matches: (url) =>
			url.hostname !== 'old.reddit.com' && /(^|\.)reddit\.com$/.test(url.hostname) && !/\.(json|rss|xml)$/i.test(url.pathname),
		rewrite: (url) => {
			url.hostname = 'redlib.hbubli.cc';
		},
		// This instance sits behind an Anubis gate that only lets curl through.
		headers: CURL_HEADERS,
	},
];

/**
 * Rewrite a URL to a better source, if one is known. Sources serve their content
 * without JavaScript, so they never need rendering.
 */
export function rewriteUrl(url: string): { url: string; headers: Record<string, string> } | undefined {
	const parsed = new URL(url);
	for (const { matches, rewrite, headers = BROWSER_HEADERS } of URL_REWRITES) {
		if (matches(parsed)) {
			rewrite(parsed);
			return { url: parsed.toString(), headers };
		}
	}
}
