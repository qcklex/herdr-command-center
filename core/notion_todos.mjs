import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFile } from 'node:child_process';

export const NOTION_API = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';
export const LIMITS = Object.freeze({ pages: 10, requests: 80, depth: 6, perPage: 300, text: 300, heading: 120, title: 120, timeoutMs: 8000 });
const HEADINGS = ['heading_1', 'heading_2', 'heading_3'];
const NO_DESCENT = ['child_page', 'child_database', 'link_to_page', 'synced_block'];

/**
 * @param {unknown} v a Notion page id, with or without dashes, or a Notion page link
 * @returns {string|null} the 32 character id, or null when it is not one
 */
export function pageId(v) {
  if (typeof v !== 'string' || v.length > 400) return null;
  const bare = v.trim().split(/[?#]/)[0].replace(/-/g, '');
  const m = /([0-9a-f]{32})$/i.exec(bare);
  return m ? m[1].toLowerCase() : null;
}

export const KEYCHAIN = Object.freeze({ service: 'herdr-command-center', account: 'notion-token' });

/**
 * @param {{run?: typeof execFile}} [o]
 * @returns {() => Promise<string|null>} reads the token from the macOS Keychain; null when there is none
 */
export function keychainToken({ run = execFile } = {}) {
  return () => new Promise(resolve => {
    run('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN.service, '-a', KEYCHAIN.account, '-w'], { timeout: 5000, encoding: 'utf8' }, (err, out) => resolve(err ? null : String(out ?? '').trim() || null));
  });
}

/**
 * @param {string} file a JSON file shaped {"pages": ["page id or link", ...]}
 * @returns {() => unknown[]}
 */
export function pagesFromFile(file) {
  return () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(j?.pages) ? j.pages : []; } catch { return []; } };
}

const plain = (s, max) => String(s ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const richText = (rt, max) => plain((Array.isArray(rt) ? rt : []).map(x => (typeof x?.plain_text === 'string' ? x.plain_text : '')).join(''), max);

/**
 * @param {{token?: () => (string|null|Promise<string|null>), pages?: () => unknown[], fetch?: typeof globalThis.fetch, now?: () => number, ttlMs?: number}} [o]
 */
export function createNotionTodos({ token = () => null, pages = () => [], fetch: doFetch = globalThis.fetch, now = () => Date.now(), ttlMs = 60000 } = {}) {
  let cache = null, running = null;
  const base = extra => ({ ok: true, enabled: true, connected: false, configured: false, pages: [], open: 0, done: 0, truncated: false, problem: null, at: now(), ...extra });

  async function scan() {
    const ids = [...new Set((Array.isArray(pages()) ? pages() : []).map(pageId).filter(Boolean))].slice(0, LIMITS.pages);
    let key = null;
    try { key = await token(); } catch { key = null; }
    if (typeof key !== 'string' || !/^[\x21-\x7e]{20,400}$/.test(key)) return base({ configured: ids.length > 0 });
    if (!ids.length) return base({ connected: true });
    let requests = 0, truncated = false, refused = false;
    /** @type {(rel: string) => Promise<any>} */
    const get = async rel => {
      if (requests >= LIMITS.requests) { truncated = true; return null; }
      requests++;
      const r = await doFetch(`${NOTION_API}${rel}`, { method: 'GET', redirect: 'error', headers: { authorization: `Bearer ${key}`, 'notion-version': NOTION_VERSION }, signal: AbortSignal.timeout(LIMITS.timeoutMs) });
      if (r.status === 401) refused = true;
      if (!r.ok) throw Object.assign(new Error('notion'), { status: r.status });
      return r.json();
    };
    const out = [];
    for (const id of ids) {
      const page = { id, title: 'Notion page', open: 0, done: 0, items: [], problem: null };
      out.push(page);
      try {
        const meta = await get(`/pages/${id}`);
        const titleProp = Object.values(meta?.properties ?? {}).find(p => p?.type === 'title');
        page.title = richText(titleProp?.title, LIMITS.title) || page.title;
        let heading = '';
        const walk = async (blockId, depth) => {
          let cursor = null;
          do {
            const res = await get(`/blocks/${blockId}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}`);
            if (!res) return;
            for (const b of Array.isArray(res.results) ? res.results : []) {
              const type = typeof b?.type === 'string' ? b.type : '';
              if (HEADINGS.includes(type)) heading = richText(b[type]?.rich_text, LIMITS.heading);
              if (type === 'to_do') {
                const text = richText(b.to_do?.rich_text, LIMITS.text);
                if (text && b.to_do?.checked === true) page.done++;
                else if (text) {
                  page.open++;
                  if (page.items.length < LIMITS.perPage) page.items.push({ id: crypto.createHash('sha1').update(`${id}\n${text}`).digest('hex').slice(0, 10), text, heading });
                  else truncated = true;
                }
              }
              const bid = pageId(b?.id);
              if (b?.has_children === true && bid && !NO_DESCENT.includes(type)) { if (depth < LIMITS.depth) await walk(bid, depth + 1); else truncated = true; }
            }
            cursor = res.has_more === true && typeof res.next_cursor === 'string' ? res.next_cursor : null;
          } while (cursor);
        };
        await walk(id, 0);
      } catch (e) {
        const status = /** @type {any} */ (e)?.status;
        page.problem = status === 401 ? 'Notion refused the token.' : status === 404 || status === 403 ? 'This page is not shared with the Command Center connection in Notion.' : status === 429 ? 'Notion asked to slow down. Try again in a minute.' : 'Notion could not be reached.';
        if (refused) break;
      }
    }
    return base({
      connected: !refused, configured: true, pages: out, truncated,
      open: out.reduce((n, p) => n + p.open, 0), done: out.reduce((n, p) => n + p.done, 0),
      problem: refused ? 'Notion refused the token. Make a new one and save it again.' : null,
    });
  }

  return {
    /** @returns {Promise<Record<string, any>>} */
    read() {
      if (cache && now() - cache.at <= ttlMs) return Promise.resolve(cache);
      if (!running) running = scan().then(r => { cache = r; return r; }).finally(() => { running = null; });
      return running;
    },
  };
}
