import { BrowserWindow, screen } from 'electron';

export const EDGES = ['left', 'right'];
const MAX_SIDE = 800;

const clampInt = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : null);

export function dockBounds(workArea, edge, w, h) {
  const x = edge === 'left' ? workArea.x : workArea.x + workArea.width - w;
  const y = workArea.y + Math.round(Math.max(0, workArea.height - h) * 0.33);
  return { x, y, width: w, height: h };
}

/**
 * @param {{ origin: string, token: string, edge?: 'left'|'right', visible?: boolean }} o
 *   visible:false builds the window but never shows it (smoke tests).
 */
export async function createPill({ origin, token, edge = 'left', visible = true }) {
  const state = { edge: EDGES.includes(edge) ? edge : 'left', w: 56, h: 56 };
  const win = new BrowserWindow({
    width: state.w, height: state.h, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, title: 'herdr voice pill',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const sameOrigin = url => { try { return new URL(url).origin === origin; } catch { return false; } };
  win.webContents.on('will-navigate', (e, url) => { if (!sameOrigin(url)) e.preventDefault(); });
  win.webContents.on('will-redirect', (e, url) => { if (!sameOrigin(url)) e.preventDefault(); });

  const place = () => {
    if (win.isDestroyed()) return;
    const area = screen.getPrimaryDisplay().workArea;
    win.setBounds(dockBounds(area, state.edge, state.w, state.h));
  };
  async function fit() {
    if (win.isDestroyed()) return null;
    try {
      const [w, h] = await win.webContents.executeJavaScript('[Number(document.documentElement.dataset.w), Number(document.documentElement.dataset.h)]');
      const nw = clampInt(w, 1, MAX_SIDE), nh = clampInt(h, 1, MAX_SIDE);
      if (nw && nh && (nw !== state.w || nh !== state.h)) { state.w = nw; state.h = nh; place(); }
    } catch { /* page not ready: keep the last size */ }
    return { w: state.w, h: state.h };
  }
  win.webContents.on('page-title-updated', event => { event.preventDefault(); fit(); });
  await win.loadURL(`${origin}/pill.html?edge=${state.edge}&t=${encodeURIComponent(token)}`);
  await fit(); place();
  if (visible) win.showInactive();

  return {
    window: win,
    get edge() { return state.edge; },
    get size() { return { w: state.w, h: state.h }; },
    fit,
    async setEdge(next) {
      if (!EDGES.includes(next) || next === state.edge || win.isDestroyed()) return;
      state.edge = next;
      await win.loadURL(`${origin}/pill.html?edge=${next}&t=${encodeURIComponent(token)}`);
      await fit(); place();
    },
    close() { try { if (!win.isDestroyed()) win.destroy(); } catch { /* gone */ } },
  };
}
