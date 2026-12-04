// Dev-only actuator for `tools/proctor-sim` (the external stealth observer).
//
// proctor-sim runs OUTSIDE this process and needs the real overlay shown and
// hidden on demand. Debugging flags hang this app's startup, and driving
// global hotkeys needs Accessibility permission, so the sim writes one line to
// a file instead. Enabled only in a dev run with NATIVELY_PROCTOR_SIM_CTL set;
// packaged builds never import it.
//
// Protocol: write "<seq> <action>\n" to <dir>/command, poll <dir>/ack for
// { seq, action, ok, at }. `seq` makes the same action repeatable.

import fs from 'node:fs';
import path from 'node:path';

export interface ProctorSimHandlers {
  hideLauncher(): void;
  showOverlay(): void;
  expandOverlay(): void;
  hideOverlay(): void;
  markOverlay(on: boolean): void;
  quit(): void;
}

export function startProctorSimControl(
  dir: string,
  handlers: ProctorSimHandlers,
  pollMs = 50,
): { stop(): void } {
  fs.mkdirSync(dir, { recursive: true });
  const commandPath = path.join(dir, 'command');
  const ackPath = path.join(dir, 'ack');
  let last = '';

  const timer = setInterval(() => {
    let raw = '';
    try {
      raw = fs.readFileSync(commandPath, 'utf8').trim();
    } catch {
      return; // no command yet
    }
    if (!raw || raw === last) return;
    last = raw;
    const [seq, action] = raw.split(/\s+/, 2);
    let ok = true;
    try {
      if (action === 'hide-launcher') handlers.hideLauncher();
      else if (action === 'show-overlay') handlers.showOverlay();
      else if (action === 'expand-overlay') handlers.expandOverlay();
      else if (action === 'hide-overlay') handlers.hideOverlay();
      else if (action === 'mark-overlay') handlers.markOverlay(true);
      else if (action === 'unmark-overlay') handlers.markOverlay(false);
      else if (action === 'quit') handlers.quit();
      else if (action !== 'noop') ok = false;
    } catch {
      ok = false;
    }
    try {
      fs.writeFileSync(ackPath, JSON.stringify({ seq: Number(seq) || 0, action, ok, pid: process.pid, at: Date.now() }));
    } catch {
      // A missing ack only makes the sim time out; the command already ran.
    }
  }, pollMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
