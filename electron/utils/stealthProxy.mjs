// Stealth-mode proxy.
//
// Electron's session.setProxy covers Chromium (renderer fetch, net.fetch, wss
// in a window). LLM calls and speech-to-text sockets in the main process use
// Node's http(s) and the `ws` package, which ignore the session. The same
// validated URL is handed to both: one proxy URI is Chromium's fallback for
// every scheme (https, and wss via the https proxy), and the agents below
// tunnel Node HTTPS and WSS through it. No proxy packages — CONNECT and
// SOCKS are a few dozen lines of node:net.
//
// Loopback stays direct so Ollama and the other local servers keep working.
// The destination hostname is sent to the proxy, so the OS resolver never
// sees it.

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const SCHEMES = new Set(['http', 'https', 'socks', 'socks4', 'socks5']);

/** Hosts that must not enter the tunnel (local models, loopback IPC). */
export const STEALTH_PROXY_BYPASS = 'localhost,127.0.0.1,[::1],<local>';

/**
 * @param {unknown} raw
 * @returns {string | null} canonical proxy URL, '' when unset, null when invalid
 */
export function normalizeStealthProxy(raw) {
    if (raw == null) return '';
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (/[\r\n\0]/.test(trimmed)) return null; // URL can normalize embedded newlines; reject before parsing

    let url;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }
    const scheme = url.protocol.slice(0, -1);
    if (!SCHEMES.has(scheme)) return null;
    if (!url.hostname) return null;
    if (url.pathname && url.pathname !== '/') return null;
    if (url.search || url.hash) return null;
    if (url.port) {
        const port = Number(url.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    }

    let user = '';
    if (url.username || url.password) {
        const name = safeDecode(url.username);
        const pass = safeDecode(url.password);
        if (name == null || pass == null) return null;
        user = `${encodeURIComponent(name)}${url.password ? `:${encodeURIComponent(pass)}` : ''}@`;
    }
    const host = url.hostname; // URL already includes brackets for IPv6 literals
    const port = url.port ? `:${url.port}` : '';
    return `${scheme}://${user}${host}${port}`;
}

/** Chromium proxy rules reject userinfo; auth is applied separately for Node. */
export function chromiumProxyRules(canonical) {
    const url = new URL(canonical);
    const host = url.hostname; // URL already includes brackets for IPv6 literals
    const port = url.port ? `:${url.port}` : '';
    return `${url.protocol}//${host}${port}`;
}

/**
 * What to pass to session.setProxy.
 * Off, or on with an empty value, clears. On with a bad value skips so the
 * bad string is never installed.
 *
 * @param {boolean} undetectable
 * @param {unknown} raw
 * @returns {{ action: 'clear', config: { proxyRules: '' } }
 *   | { action: 'skip' }
 *   | { action: 'apply', config: { proxyRules: string, proxyBypassRules: string }, nodeProxyUrl: string }}
 */
export function sessionProxyConfig(undetectable, raw) {
    if (!undetectable) return { action: 'clear', config: { proxyRules: '' } };
    const canonical = normalizeStealthProxy(raw);
    if (canonical == null) return { action: 'skip' };
    if (!canonical) return { action: 'clear', config: { proxyRules: '' } };
    return {
        action: 'apply',
        config: {
            proxyRules: chromiumProxyRules(canonical),
            proxyBypassRules: STEALTH_PROXY_BYPASS,
        },
        nodeProxyUrl: canonical,
    };
}

export function proxyLogLabel(rules) {
    try {
        const url = new URL(String(rules));
        const host = url.hostname; // URL already includes brackets for IPv6 literals
        return `${url.protocol}//${host}${url.port ? `:${url.port}` : ''}`;
    } catch {
        return 'proxy';
    }
}

/** @param {string} hostname */
export function isDirectHost(hostname) {
    const host = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;
    if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
    if (host.endsWith('.localhost')) return true;
    return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

/**
 * @param {string} proxyUrl canonical proxy URL
 * @param {{ keepAlive?: boolean, handshakeTimeoutMs?: number }} [opts]
 */
export function createTunnelAgents(proxyUrl, opts = {}) {
    const timeoutMs = opts.handshakeTimeoutMs ?? 20_000;
    const keepAlive = opts.keepAlive !== false;
    const make = (kind) => {
        const AgentClass = kind === 'https' ? https.Agent : http.Agent;
        const agent = new AgentClass({ keepAlive });
        // Node's http.Agent does not read `createConnection` from constructor
        // options. Assign it on the instance. Return nothing from the function:
        // Node applies a returned socket before an async handshake finishes.
        agent.createConnection = (options, callback) => {
            const cb = typeof callback === 'function' ? callback : () => {};
            // `host` is often "name:port" (legacy url.parse, some ws builds).
            // Prefer `hostname`, which never includes the port.
            const { host, port } = endpointOf(options, kind);
            if (!host || /[\r\n\0\s]/.test(host)) {
                cb(new Error('invalid proxy target'));
                return;
            }
            if (isDirectHost(host)) {
                connectDirect(kind, options, host, port, cb);
                return;
            }
            openTunnel(proxyUrl, host, port, timeoutMs)
                .then((raw) => {
                    if (kind === 'http') {
                        cb(null, raw);
                        return;
                    }
                    const tlsSocket = tls.connect(tlsOptions(options, host, raw, port));
                    settleSocket(tlsSocket, 'secureConnect', cb, raw);
                })
                .catch((err) => cb(err));
        };
        return agent;
    };
    return { http: make('http'), https: make('https') };
}

let savedAgents = null;
let savedAxios = null;

/** Point Node http(s) — axios and `ws` — at the tunnel. Idempotent. */
export function installNodeStealthProxy(proxyUrl) {
    if (!savedAgents) {
        savedAgents = { http: http.globalAgent, https: https.globalAgent };
    }
    const agents = createTunnelAgents(proxyUrl);
    http.globalAgent = agents.http;
    https.globalAgent = agents.https;
    const axios = axiosLib();
    if (axios) {
        if (!savedAxios) {
            savedAxios = {
                httpAgent: axios.defaults.httpAgent,
                httpsAgent: axios.defaults.httpsAgent,
                proxy: axios.defaults.proxy,
            };
        }
        // proxy:false so axios does not also CONNECT via HTTP_PROXY.
        axios.defaults.httpAgent = agents.http;
        axios.defaults.httpsAgent = agents.https;
        axios.defaults.proxy = false;
    }
}

export function clearNodeStealthProxy() {
    if (savedAgents) {
        http.globalAgent = savedAgents.http;
        https.globalAgent = savedAgents.https;
        savedAgents = null;
    }
    const axios = axiosLib();
    if (axios && savedAxios) {
        axios.defaults.httpAgent = savedAxios.httpAgent;
        axios.defaults.httpsAgent = savedAxios.httpsAgent;
        axios.defaults.proxy = savedAxios.proxy;
        savedAxios = null;
    }
}

function axiosLib() {
    try {
        const mod = require('axios');
        if (mod?.defaults) return mod;
        if (mod?.default?.defaults) return mod.default;
    } catch { /* tests and bundles without axios */ }
    return null;
}

function defaultProxyPort(scheme) {
    if (scheme === 'http') return 80;
    if (scheme === 'https') return 443;
    return 1080;
}

function stripHost(host) {
    return String(host || '').replace(/^\[|\]$/g, '');
}

/** Split a request target. `hostname` wins; a bare `host` may embed `:port`. */
function endpointOf(options, kind) {
    const fallback = kind === 'https' ? 443 : 80;
    const explicit = options.hostname != null && options.hostname !== '';
    let host = String(explicit ? options.hostname : (options.host || ''));
    let port = Number(options.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) port = 0;
    if (!explicit) {
        const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(host);
        if (v6) {
            host = v6[1];
            if (!port && v6[2]) port = Number(v6[2]);
        } else if (net.isIP(host) === 0) {
            const idx = host.lastIndexOf(':');
            const suffix = idx > 0 ? host.slice(idx + 1) : '';
            if (/^\d+$/.test(suffix)) {
                const embedded = Number(suffix);
                host = host.slice(0, idx);
                if (!port || port === fallback) port = embedded;
            }
        }
    }
    return { host: stripHost(host), port: port || fallback };
}

function safeDecode(value) {
    try {
        const decoded = decodeURIComponent(value || '');
        if (/[\r\n\0]/.test(decoded)) return null;
        return decoded;
    } catch {
        return null;
    }
}

function proxyTlsOptions(hostname, port) {
    /** @type {import('tls').ConnectionOptions} */
    const opts = { host: hostname, port };
    if (!net.isIP(hostname)) opts.servername = hostname;
    return opts;
}

function tlsOptions(options, host, socket, port) {
    const servername = options.servername || (net.isIP(host) ? undefined : host);
    /** @type {import('tls').ConnectionOptions} */
    const opts = {};
    if (socket) opts.socket = socket;
    else {
        opts.host = host;
        opts.port = Number(port) || Number(options.port) || 443;
    }
    if (servername) opts.servername = servername;
    if (options.ALPNProtocols) opts.ALPNProtocols = options.ALPNProtocols;
    if (options.rejectUnauthorized !== undefined) opts.rejectUnauthorized = options.rejectUnauthorized;
    if (options.ciphers) opts.ciphers = options.ciphers;
    if (options.minVersion) opts.minVersion = options.minVersion;
    if (options.maxVersion) opts.maxVersion = options.maxVersion;
    return opts;
}

function connectDirect(kind, options, host, port, cb) {
    const socket = kind === 'https'
        ? tls.connect(tlsOptions(options, host, null, port))
        : net.connect({ host, port });
    settleSocket(socket, kind === 'https' ? 'secureConnect' : 'connect', cb);
}

function settleSocket(socket, event, cb, alsoDestroy) {
    const onErr = (err) => {
        socket.off(event, onOk);
        if (alsoDestroy) alsoDestroy.destroy();
        cb(err);
    };
    const onOk = () => {
        socket.off('error', onErr);
        cb(null, socket);
    };
    socket.once('error', onErr);
    socket.once(event, onOk);
}

function openTunnel(proxyUrl, targetHost, targetPort, timeoutMs) {
    const proxy = new URL(proxyUrl);
    const scheme = proxy.protocol.slice(0, -1);
    const port = Number(proxy.port) || defaultProxyPort(scheme);
    return new Promise((resolve, reject) => {
        let settled = false;
        const socket = scheme === 'https'
            ? tls.connect(proxyTlsOptions(proxy.hostname, port))
            : net.connect({ host: proxy.hostname, port });
        const timer = setTimeout(() => {
            finish(new Error('proxy connection timed out'));
        }, timeoutMs);
        timer.unref?.();
        const finish = (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (err) {
                socket.destroy();
                reject(err);
                return;
            }
            socket.setTimeout(0);
            resolve(socket);
        };
        socket.on('error', (err) => finish(err));
        socket.once(scheme === 'https' ? 'secureConnect' : 'connect', () => {
            if (settled) return;
            const handshake = scheme === 'socks5' || scheme === 'socks'
                ? socks5Handshake(socket, proxy, targetHost, targetPort)
                : scheme === 'socks4'
                    ? socks4Handshake(socket, proxy, targetHost, targetPort)
                    : httpConnectHandshake(socket, proxy, targetHost, targetPort);
            handshake.then(() => finish(null)).catch((err) => finish(err));
        });
    });
}

function waitReadable(socket) {
    if (socket.destroyed || socket.readableEnded) {
        return Promise.reject(new Error('proxy socket closed'));
    }
    // Bytes can land between a failed read() and this listener. Checking
    // readableLength on both sides of the subscribe closes that gap.
    if (socket.readableLength > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        let settled = false;
        const done = (err) => {
            if (settled) return;
            settled = true;
            socket.off('readable', onReadable);
            socket.off('error', onError);
            socket.off('close', onClose);
            if (err) reject(err);
            else resolve();
        };
        const onReadable = () => done(null);
        const onError = (err) => done(err);
        const onClose = () => done(new Error('proxy socket closed'));
        socket.once('readable', onReadable);
        socket.once('error', onError);
        socket.once('close', onClose);
        if (socket.readableLength > 0) done(null);
    });
}

async function readN(socket, n) {
    const parts = [];
    let got = 0;
    while (got < n) {
        const chunk = socket.read(n - got);
        if (chunk?.length) {
            parts.push(chunk);
            got += chunk.length;
            continue;
        }
        if (socket.readableEnded || socket.destroyed) throw new Error('proxy socket closed during handshake');
        await waitReadable(socket);
    }
    return Buffer.concat(parts, got);
}

async function readHttpHead(socket) {
    /** @type {Buffer[]} */
    const parts = [];
    let total = 0;
    for (;;) {
        const chunk = socket.read();
        if (chunk?.length) {
            parts.push(chunk);
            total += chunk.length;
            if (total > 16384) throw new Error('proxy response too large');
            const all = Buffer.concat(parts, total);
            const idx = all.indexOf('\r\n\r\n');
            if (idx !== -1) {
                const rest = all.subarray(idx + 4);
                if (rest.length) socket.unshift(rest);
                return all.subarray(0, idx).toString('latin1');
            }
            continue;
        }
        if (socket.readableEnded || socket.destroyed) throw new Error('proxy socket closed during handshake');
        await waitReadable(socket);
    }
}

async function httpConnectHandshake(socket, proxy, host, port) {
    const name = safeDecode(proxy.username);
    const pass = safeDecode(proxy.password);
    if (name == null || pass == null) throw new Error('invalid proxy credential');
    const authority = net.isIP(host) === 6 ? `[${host}]:${port}` : `${host}:${port}`;
    const auth = name || pass
        ? `Proxy-Authorization: Basic ${Buffer.from(`${name}:${pass}`).toString('base64')}\r\n`
        : '';
    socket.write(
        `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth}\r\n`,
    );
    const head = await readHttpHead(socket);
    const status = head.split('\r\n', 1)[0] || '';
    if (!/^HTTP\/1\.[01] 200\b/.test(status)) {
        throw new Error(`proxy CONNECT failed: ${status || 'empty response'}`);
    }
}

async function socks5Handshake(socket, proxy, host, port) {
    const name = safeDecode(proxy.username);
    const pass = safeDecode(proxy.password);
    if (name == null || pass == null) throw new Error('invalid proxy credential');
    const user = Buffer.from(name);
    const password = Buffer.from(pass);
    if (user.length > 255 || password.length > 255) throw new Error('socks credential too long');
    socket.write(user.length || password.length
        ? Buffer.from([0x05, 0x01, 0x02])
        : Buffer.from([0x05, 0x01, 0x00]));
    const greeting = await readN(socket, 2);
    if (greeting[0] !== 0x05) throw new Error('socks5: bad version');
    if (greeting[1] === 0x02) {
        socket.write(Buffer.concat([
            Buffer.from([0x01, user.length]),
            user,
            Buffer.from([password.length]),
            password,
        ]));
        const auth = await readN(socket, 2);
        if (auth[1] !== 0x00) throw new Error('socks5 authentication rejected');
    } else if (greeting[1] !== 0x00) {
        throw new Error('socks5: no acceptable auth method');
    }
    const hostBuf = Buffer.from(host);
    if (hostBuf.length < 1 || hostBuf.length > 255) throw new Error('socks5: bad hostname');
    const req = Buffer.alloc(7 + hostBuf.length);
    req[0] = 0x05;
    req[1] = 0x01;
    req[2] = 0x00;
    req[3] = 0x03;
    req[4] = hostBuf.length;
    hostBuf.copy(req, 5);
    req.writeUInt16BE(port, 5 + hostBuf.length);
    socket.write(req);
    const head = await readN(socket, 4);
    if (head[1] !== 0x00) throw new Error(`socks5 connect failed (${head[1]})`);
    const atyp = head[3];
    if (atyp === 0x01) await readN(socket, 6);
    else if (atyp === 0x04) await readN(socket, 18);
    else if (atyp === 0x03) {
        const len = (await readN(socket, 1))[0];
        await readN(socket, len + 2);
    } else {
        throw new Error('socks5: bad bind address');
    }
}

async function socks4Handshake(socket, proxy, host, port) {
    const name = safeDecode(proxy.username);
    if (name == null) throw new Error('invalid proxy credential');
    const user = Buffer.from(name);
    const hostBuf = Buffer.from(host);
    const req = Buffer.alloc(9 + user.length + hostBuf.length + 1);
    req[0] = 0x04;
    req[1] = 0x01;
    req.writeUInt16BE(port, 2);
    // 0.0.0.1 means the hostname follows the user id (SOCKS4a).
    req[4] = 0;
    req[5] = 0;
    req[6] = 0;
    req[7] = 1;
    user.copy(req, 8);
    req[8 + user.length] = 0;
    hostBuf.copy(req, 9 + user.length);
    req[9 + user.length + hostBuf.length] = 0;
    socket.write(req);
    const reply = await readN(socket, 8);
    if (reply[1] !== 0x5a) throw new Error(`socks4 connect failed (${reply[1]})`);
}
