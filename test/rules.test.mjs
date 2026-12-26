import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanUrl, createRules, normalizeUrl, parseRobots } from '../src/crawl/rules.js';
import { rewriteCss } from '../src/capture/css.js';

test('normalizeUrl removes tracking, fragments and trailing slashes only', () => {
  assert.equal(normalizeUrl('https://a.com/b/?utm_source=x&id=2&ref=y#top'), 'https://a.com/b?id=2&ref=y');
  assert.equal(normalizeUrl('https://a.com/'), 'https://a.com/');
  assert.equal(normalizeUrl('nope'), null);
  assert.equal(cleanUrl('https://a.com/b/?utm_source=x&id=2#top'), 'https://a.com/b/?id=2');
});

test('crawl rules', () => {
  const allows = createRules({ startUrl: 'https://www.a.com/', include: ['/docs/*'], exclude: ['*/old'], denylist: ['[', 'secret'] });
  assert.ok(allows('https://www.a.com/'));
  assert.ok(allows('https://a.com/docs/x'));
  for (const url of ['https://a.com/blog', 'https://a.com/docs/old', 'https://a.com/docs/secret', 'https://a.com/docs/x.pdf',
    'https://b.com/docs/x', 'https://a.com:81/docs/x', 'https://a.com/docs/logout', 'https://a.com/docs/sign-out']) assert.ok(!allows(url), url);
});

test('path rules cover query strings', () => {
  const allows = createRules({ startUrl: 'https://a.com/', include: ['/docs', '/search'], exclude: ['/search', '/docs?draft=*'] });
  assert.ok(allows('https://a.com/docs?page=2'));
  for (const url of ['https://a.com/search?q=x', 'https://a.com/docs?draft=1']) assert.ok(!allows(url), url);
});

test('links that act on the account are not followed', () => {
  const allows = createRules({ startUrl: 'https://a.com/' });
  for (const path of ['/account/delete?id=1', '/items/5/remove', '/delete.php?id=2', '/unsubscribe', '/cart/add/5', '/p?action=delete&id=1', '/shop?add-to-cart=9', '/x?_wpnonce=1']) {
    assert.ok(!allows(`https://a.com${path}`), path);
  }
  for (const path of ['/blog/how-to-delete-a-branch', '/removed-features', '/cart', '/p?action=view']) assert.ok(allows(`https://a.com${path}`), path);
});

test('robots.txt uses the longest match and the most specific group', () => {
  const robots = parseRobots('User-agent: *\nDisallow: /a\nAllow: /a/b\nDisallow: /*.php$\nCrawl-delay: 2\n\nUser-agent: other\nDisallow: /');
  assert.equal(robots.delayMs, 2000);
  assert.deepEqual(['/', '/a/x', '/a/b/c', '/x.php', '/x.php?y'].map(robots.allows), [true, false, true, false, true]);
  assert.ok(!parseRobots('User-agent: snapsite\nDisallow: /\n\nUser-agent: *\nAllow: /').allows('/x'));
});

test('rewriteCss replaces URLs but not comments, strings or fragments', async () => {
  const css = `@import "a.css" screen;/* url(no.png) */a{b:url( 'x y.png' )}c::before{content:"url(no.png)"}d{mask:url(#m)}
@font-face{src:url(f.woff2) format("woff2")}e:not(:defined){background:url("a\\)b.png")}`;
  const seen = [];
  const out = await rewriteCss(css, ({ url, type }) => { seen.push([type, url]); return 'N'; });
  assert.deepEqual(seen, [['import', 'a.css'], ['image', 'x y.png'], ['font', 'f.woff2'], ['image', 'a)b.png']]);
  assert.match(out, /@import url\("N"\) screen;\/\* url\(no\.png\) \*\//);
  assert.match(out, /content:"url\(no\.png\)"/);
});
