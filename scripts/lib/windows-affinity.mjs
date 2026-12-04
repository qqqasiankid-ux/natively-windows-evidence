// Pure Win32 helpers shared by the Windows capture-exclusion harness and its
// tests. Values are from wingdi.h / winuser.h.
export const WDA_NONE = 0x0;
export const WDA_MONITOR = 0x1;
export const WDA_EXCLUDEFROMCAPTURE = 0x11;
export const WS_EX_TOOLWINDOW = 0x00000080;
export const WS_EX_NOACTIVATE = 0x08000000;

/** Parse the one-line output of the PowerShell probe: "ok|affinity|exstyle". */
export function parseProbeOutput(text) {
  const [ok, affinity, exstyle] = String(text).trim().split('|');
  return {
    ok: String(ok).toLowerCase() === 'true' || String(ok) === '1',
    affinity: Number(affinity),
    exstyle: Number(exstyle),
    hasToolWindow: (Number(exstyle) & WS_EX_TOOLWINDOW) !== 0,
    hasNoActivate: (Number(exstyle) & WS_EX_NOACTIVATE) !== 0,
  };
}

/** True when the window is excluded from capture on the current Windows build. */
export function isCaptureExcluded(affinity) {
  return affinity === WDA_EXCLUDEFROMCAPTURE || affinity === WDA_MONITOR;
}
