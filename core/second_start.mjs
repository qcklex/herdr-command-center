import path from 'node:path';

/** @param {string[]} argv @param {string} key @returns {string|undefined} */
const valueOf = (argv, key) => {
  const eq = argv.find(a => typeof a === 'string' && a.startsWith(`${key}=`));
  if (eq) return eq.slice(key.length + 1);
  const i = argv.indexOf(key);
  const next = i >= 0 ? argv[i + 1] : undefined;
  return typeof next === 'string' && !next.startsWith('--') ? next : undefined;
};

/**
 * The app keeps one window. When it is started again for another herdr session, this says which one was asked for, so the open window can tell the user instead of silently staying where it is.
 * @param {unknown} argv the second start's arguments @param {{socket?: string|null, session?: string|null}} current
 * @returns {{asked: string, current: string}|null} null when the second start asked for nothing else
 */
export function otherSession(argv, current) {
  const list = Array.isArray(argv) ? argv.filter(a => typeof a === 'string') : [];
  const here = current?.socket ? path.resolve(current.socket) : '';
  const socket = valueOf(list, '--socket');
  if (socket) { const asked = path.resolve(socket); return here && asked !== here ? { asked, current: here } : null; }
  const session = valueOf(list, '--session');
  if (session && current?.session && session !== current.session) return { asked: session, current: current.session };
  return null;
}
