// What a renderer's window.open / target="_blank" / same-window navigation may do.
//
// Nothing in the app wants a second Electron window from a link: every
// window.open() caller is a fallback for electronAPI.openExternal. Without a
// handler, Electron opened a default BrowserWindow — its own taskbar button on
// Windows and no content protection, so it showed up even in undetectable mode
// and in screen shares. Every such request is now denied, and https links go
// to the default browser — the same rule as the 'open-external' IPC for web
// URLs.
//
// A plain <a href> (no target) never reaches setWindowOpenHandler. It navigates
// the BrowserWindow, and preload would then hand that origin electronAPI.
// Same-window navigations stay on the page's http(s) origin, or inside the
// same file: directory. Pure module; wired through app.on('web-contents-created')
// in main.ts and preload.ts.

export function shouldOpenExternally(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

// Dev is http://127.0.0.1:* (also http://localhost:*). Production pages are
// file://. data: is the popover catcher, loaded with loadURL — not a click.
export function isAppPreloadOrigin(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'file:' || u.protocol === 'data:') return true;
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

// file:, data: and javascript: all report origin "null", so a string compare
// would let a markdown link leave the app. http(s) must share the origin.
// file: must stay in the loaded file's directory (opaque origins compare equal).
// shortcut: file path compare is case-sensitive; upgrade if a Windows link differs only by case.
export function allowsInAppNavigation(currentUrl: string, targetUrl: string): boolean {
  try {
    const current = new URL(currentUrl);
    const target = new URL(targetUrl);
    if (current.protocol === 'file:' || target.protocol === 'file:') {
      if (current.protocol !== 'file:' || target.protocol !== 'file:') return false;
      const dir = current.pathname.endsWith('/')
        ? current.pathname
        : current.pathname.replace(/[^/]*$/, '');
      // A file at the volume root would make dir "/" and allow every file.
      if (dir.length <= 1) return target.pathname === current.pathname;
      return target.pathname.startsWith(dir);
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return false;
    return target.origin === current.origin;
  } catch {
    return false;
  }
}
