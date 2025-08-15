
// Minimal Vercel Serverless Function (no vercel.json needed)
// URL after deploy: https://<project>.vercel.app/api/yokogao
const FEED_TITLE = "Yokogao Magazine — Editorial (Full Text)";
const FEED_LINK = "https://www.yokogaomag.com/editorial";
const FEED_DESC = "Unofficial full-text RSS for Yokogao Magazine's Editorial section.";

const MAX_PAGES = parseInt(process.env.MAX_PAGES || "20", 10);
const CACHE_SECONDS = parseInt(process.env.CACHE_SECONDS || "900", 10);

export default async function handler(req, res) {
  try {
    const xml = await buildFeed();
    res.setHeader("Content-Type", "application/rss+xml; charset=utf-8");
    res.setHeader("Cache-Control", `public, max-age=${CACHE_SECONDS}`);
    res.status(200).send(xml);
  } catch (err) {
    console.error(err);
    res.status(500).send("Feed error");
  }
}

async function buildFeed() {
  const articleURLs = await crawlEditorial();
  const items = await fetchArticlesThrottled(articleURLs, 6);
  items.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:atom="http://www.w3.org/2005/Atom"
  xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>${xmlEscape(FEED_TITLE)}</title>
    <link>${xmlEscape(FEED_LINK)}</link>
    <description>${xmlEscape(FEED_DESC)}</description>
    <language>en</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    ${items.map(item => `
      <item>
        <title>${xmlEscape(item.title)}</title>
        <link>${xmlEscape(item.link)}</link>
        <guid isPermaLink="true">${xmlEscape(item.guid)}</guid>
        <author>${xmlEscape(item.author)}</author>
        <pubDate>${xmlEscape(item.pubDate)}</pubDate>
        <content:encoded><![CDATA[
${item.content}
        ]]></content:encoded>
      </item>
    `).join("")}
  </channel>
</rss>`;
  return xml;
}

async function crawlEditorial() {
  const seen = new Set();
  const urls = [];
  let nextURL = FEED_LINK;

  for (let i = 0; i < MAX_PAGES && nextURL; i++) {
    const html = await (await fetch(nextURL, { headers: uaHeaders() })).text();
    const matches = [...html.matchAll(/href="(https:\/\/www\.yokogaomag\.com\/editorial\/[^"#\s]+)"/g)]
      .map(m => m[1])
      .filter(u => !u.endsWith("/editorial") && !u.includes("?"))
      .filter(u => u.split("/").length > 5);
    for (const u of matches) {
      if (!seen.has(u)) { seen.add(u); urls.push(u); }
    }
    const older = html.match(/href="(https:\/\/www\.yokogaomag\.com\/editorial[^"]+)"[^>]*>\s*Older Posts\s*<\/a>/i);
    nextURL = older ? older[1] : null;
  }
  return urls;
}

async function fetchArticlesThrottled(urls, concurrency = 6) {
  const out = [];
  for (let i = 0; i < urls.length; i += concurrency) {
    const slice = urls.slice(i, i + concurrency);
    const part = await Promise.all(slice.map(getArticle));
    out.push(...part);
  }
  return out;
}

async function getArticle(u) {
  const res = await fetch(u, { headers: uaHeaders() });
  const html = await res.text();

  const titleMatch = html.match(/<h1[^>]*>(.*?)<\/h1>/is);
  const title = titleMatch ? decode(titleMatch[1].trim()) : u;

  let pubDate = null;
  const monthDay = html.match(/>(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}(?:,\s*\d{4})?/i);
  const mdy = html.match(/>(\d{1,2}\/\d{1,2}\/\d{2,4})</);
  if (monthDay) {
    const s = monthDay[0].replace(/[><]/g, "");
    pubDate = new Date(s.includes(",") ? s : `${s}, ${new Date().getFullYear()}`);
  } else if (mdy) {
    pubDate = new Date(mdy[1]);
  }
  if (!pubDate) {
    const lm = res.headers.get("last-modified");
    pubDate = lm ? new Date(lm) : new Date();
  }

  const authorMatch = html.match(/Written\s+By\s+<[^>]*>(.*?)<\/a?>/i) || html.match(/By\s+<[^>]*>(.*?)<\/a?>/i);
  const author = authorMatch ? strip(decode(authorMatch[1])) : "Yokogao Magazine";

  const imgMatch = html.match(/<img[^>]+src="(https:\/\/[^"]+yokogaomag[^"]+)"[^>]*>/i);
  const hero = imgMatch ? imgMatch[1] : null;

  const body = extractBody(html, titleMatch);
  const content = sanitizeForRSS(body, hero);

  return { title, link: u, guid: u, author, pubDate: pubDate.toUTCString(), content };
}

function extractBody(html, titleMatch) {
  const startIdx = titleMatch ? html.indexOf(titleMatch[0]) : 0;
  const stops = [
    html.search(/>Trending articles</i),
    html.search(/>Explore hidden gaps in Japanese culture</i),
    html.search(/<footer[^>]*>/i),
  ].filter(i => i > startIdx);
  const stopIdx = stops.length ? Math.min(...stops) : html.length;
  return html.slice(startIdx, stopIdx);
}

function sanitizeForRSS(html, heroUrl) {
  let h = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  const allowed = /<(p|h2|h3|blockquote|ul|ol|li|em|i|strong|b|figure|figcaption|img)(\s[^>]*)?>|<\/(p|h2|h3|blockquote|ul|ol|li|figure|figcaption)>/gi;
  const pieces = h.match(allowed) ? h.match(allowed).join("") : "";
  const hero = heroUrl ? `<figure><img src="${heroUrl}" alt="Hero image"/></figure>` : "";
  const abs = pieces.replace(/(src|href)="\/\//g, '$1="https://')
                    .replace(/(src|href)="\//g, '$1="https://www.yokogaomag.com/');
  return hero + abs;
}

function xmlEscape(s) { return String(s).replace(/[<>&'"]/g, c => ({ "<":"&lt;", ">":"&gt;", "&":"&amp;", "'":"&apos;", '"':"&quot;" }[c])); }
function strip(s) { return s.replace(/\s+/g, " ").trim(); }
function decode(s) { try { return new TextDecoder("utf-8", { fatal: false }).decode(new TextEncoder().encode(s)); } catch { return s; } }
function uaHeaders() { return { "User-Agent": "Vercel-Serverless-RSS/1.0 (+feed generator)", "Accept": "text/html,application/xhtml+xml" }; }
