import fs from 'node:fs';
import path from 'node:path';

export const MAX_ITEMS = 500;
export const MAX_TEXT = 300;
export const MAX_NAME = 80;
const CONTROL = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const name = v => (typeof v === 'string' && v.trim() && v.trim().length <= MAX_NAME && !CONTROL.test(v) ? v.trim() : null);
const text = v => (typeof v === 'string' && v.trim() && v.trim().length <= MAX_TEXT && !/[\p{Cc}\u2028\u2029]/u.test(v.replace(/[\n\t]+/g, ' ')) ? v.replace(/[\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim() : null);

export function createTodos({ file = null, clock = { now: () => Date.now() } } = {}) {
  let items = [], seq = 0;
  const load = () => {
    if (!file) return;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!j || !Array.isArray(j.items)) return;
      for (const x of j.items.slice(0, MAX_ITEMS)) {
        const sp = name(x?.space), tx = text(x?.text), tb = x?.tab == null ? null : name(x.tab);
        if (!sp || !tx || (x.tab != null && !tb)) continue;
        items.push({ id: `t${++seq}`, space: sp, tab: tb, text: tx, done: x.done === true, at: Number.isFinite(x.at) ? x.at : 0 });
      }
    } catch { /* no file yet, or unreadable: start empty */ }
  };
  const save = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ items: items.map(({ space, tab, text: t, done, at }) => ({ space, tab, text: t, done, at })) }));
      fs.renameSync(tmp, file);
    } catch { /* not saved: the list still works until the app closes */ }
  };
  load();
  const err = (code, message) => Object.assign(new Error(message), { code });
  return {
    persistent: !!file,
    list: () => items.map(x => ({ ...x })),
    /** @param {{space?:string, tab?:string, text?:string}} [o] */
    add({ space, tab, text: t } = {}) {
      const sp = name(space), tx = text(t), tb = name(tab);
      if (!sp) throw err('bad_space', 'space must be a space name (up to 80 characters)');
      if (!tb) throw err('bad_tab', 'a to-do belongs to a tab: tab must be a tab name (up to 80 characters)');
      if (!tx) throw err('bad_text', `the to-do must be text of up to ${MAX_TEXT} characters`);
      if (items.length >= MAX_ITEMS) throw err('too_many', `there are already ${MAX_ITEMS} to-dos; remove some first`);
      const item = { id: `t${++seq}`, space: sp, tab: tb, text: tx, done: false, at: clock.now() };
      items.push(item); save(); return { ...item };
    },
    setDone(id, done) {
      const it = items.find(x => x.id === id); if (!it) throw err('not_found', 'that to-do is not there any more');
      it.done = done === true; save(); return { ...it };
    },
    remove(id) {
      const i = items.findIndex(x => x.id === id); if (i < 0) throw err('not_found', 'that to-do is not there any more');
      items.splice(i, 1); save(); return true;
    },
  };
}
