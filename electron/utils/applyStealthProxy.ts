// Installs or clears the stealth proxy on Electron's default session and on
// Node's HTTP stack. Called when undetectable mode toggles and at startup.
// Invalid URLs are not applied. An empty URL means no stealth proxy.

import { app, net, session } from 'electron';
import {
    clearNodeStealthProxy,
    installNodeStealthProxy,
    isDirectHost,
    proxyLogLabel,
    sessionProxyConfig,
} from './stealthProxy.mjs';

let applied = false;
let appliedUrl: string | null = null;
let tail: Promise<void> = Promise.resolve();
let savedFetch: typeof fetch | null = null;
let proxyAuth: { username: string; password: string } | null = null;
let loginHooked = false;

/** Serialize applies so a fast toggle cannot leave the last setProxy behind. */
export function applyElectronStealthProxy(undetectable: boolean, raw: unknown): Promise<void> {
    const run = tail.then(() => applyOnce(undetectable, raw));
    tail = run.then(() => undefined, () => undefined);
    return run;
}

async function applyOnce(undetectable: boolean, raw: unknown): Promise<void> {
    const decision = sessionProxyConfig(undetectable, raw) as {
        action: 'clear' | 'skip' | 'apply';
        config?: { proxyRules: string; proxyBypassRules?: string };
        nodeProxyUrl?: string;
    };

    if (decision.action === 'skip') {
        console.warn('[Stealth] stealthProxy is not a valid proxy URL; not applying');
        if (applied) await clearSessionProxy();
        return;
    }

    if (decision.action === 'clear') {
        // Turning undetectable on with no proxy must not drop the OS proxy.
        // Turning it off always clears, and so does erasing a proxy we installed.
        if (undetectable && !applied) return;
        await clearSessionProxy();
        return;
    }

    const nodeProxyUrl = decision.nodeProxyUrl!;
    if (applied && appliedUrl === nodeProxyUrl) return;
    await session.defaultSession.setProxy(decision.config!);
    installNodeStealthProxy(nodeProxyUrl);
    installFetchBridge();
    rememberProxyAuth(nodeProxyUrl);
    applied = true;
    appliedUrl = nodeProxyUrl;
    console.log(`[Stealth] proxy applied (${proxyLogLabel(decision.config!.proxyRules)}) for https and wss`);
}

async function clearSessionProxy(): Promise<void> {
    await session.defaultSession.setProxy({ proxyRules: '' });
    clearNodeStealthProxy();
    restoreFetchBridge();
    proxyAuth = null;
    if (applied) console.log('[Stealth] proxy cleared');
    applied = false;
    appliedUrl = null;
}

function rememberProxyAuth(proxyUrl: string): void {
    proxyAuth = null;
    try {
        const url = new URL(proxyUrl);
        if (!url.username && !url.password) return;
        proxyAuth = {
            username: decodeURIComponent(url.username),
            password: decodeURIComponent(url.password),
        };
    } catch {
        proxyAuth = null;
        return;
    }
    if (!loginHooked) {
        loginHooked = true;
        // Chromium's proxyRules string has no userinfo. Answer proxy 407s from
        // the URL the user saved.
        app.on('login', (event, _wc, _req, authInfo, callback) => {
            if (!authInfo?.isProxy || !proxyAuth) return;
            event.preventDefault();
            callback(proxyAuth.username, proxyAuth.password);
        });
    }
}

function requestHost(input: unknown): string | null {
    try {
        const raw = typeof input === 'string'
            ? input
            : input instanceof URL
                ? input.href
                : input && typeof (input as { url?: unknown }).url === 'string'
                    ? (input as { url: string }).url
                    : '';
        if (!raw) return null;
        return new URL(raw).hostname;
    } catch {
        return null;
    }
}

function installFetchBridge(): void {
    if (savedFetch) return;
    const prev = globalThis.fetch.bind(globalThis);
    savedFetch = prev;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const host = requestHost(input);
        // Loopback (Ollama, local IPC) stays on Node's fetch. Everything else
        // goes through Chromium, which is already on the stealth proxy, so
        // both HTTPS APIs and any window WSS share one route.
        if (host && isDirectHost(host)) return prev(input, init);
        return net.fetch(input as Parameters<typeof net.fetch>[0], init as Parameters<typeof net.fetch>[1]);
    }) as typeof fetch;
}

function restoreFetchBridge(): void {
    if (!savedFetch) return;
    globalThis.fetch = savedFetch;
    savedFetch = null;
}
