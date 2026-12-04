// Stealth proxy: URL checks, the session.setProxy decision, and that Node's
// HTTP stack actually tunnels (CONNECT and SOCKS5) without resolving the
// destination locally. WSS uses the same TLS-on-tunnel path as HTTPS.
//
// Run: node --test electron/utils/__tests__/StealthProxy.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {
    chromiumProxyRules,
    createTunnelAgents,
    isDirectHost,
    normalizeStealthProxy,
    sessionProxyConfig,
} from '../stealthProxy.mjs';

test('normalizeStealthProxy accepts proxy URLs and rejects everything else', () => {
    assert.equal(normalizeStealthProxy(undefined), '');
    assert.equal(normalizeStealthProxy(null), '');
    assert.equal(normalizeStealthProxy(''), '');
    assert.equal(normalizeStealthProxy('   '), '');
    assert.equal(normalizeStealthProxy(1), null);
    assert.equal(normalizeStealthProxy('socks5://127.0.0.1:1080'), 'socks5://127.0.0.1:1080');
    assert.equal(normalizeStealthProxy('  SOCKS5://127.0.0.1:1080  '), 'socks5://127.0.0.1:1080');
    assert.equal(normalizeStealthProxy('http://proxy:8080'), 'http://proxy:8080');
    assert.equal(normalizeStealthProxy('http://proxy:8080/'), 'http://proxy:8080');
    assert.equal(normalizeStealthProxy('https://proxy.example:8443'), 'https://proxy.example:8443');
    assert.equal(normalizeStealthProxy('socks4://h:1080'), 'socks4://h:1080');
    assert.equal(normalizeStealthProxy('socks://h:1080'), 'socks://h:1080');
    assert.equal(normalizeStealthProxy('socks5://[::1]:1080'), 'socks5://[::1]:1080');
    assert.equal(normalizeStealthProxy('http://user:secret@proxy.example:8080'), 'http://user:secret@proxy.example:8080');
    for (const bad of [
        'not a proxy',
        '127.0.0.1:1080',
        'ftp://proxy:21',
        'javascript:alert(1)',
        'file:///etc/passwd',
        'http://proxy:8080/extra',
        'http://proxy:8080?x=1',
        'http://proxy:8080#frag',
        'http://proxy:0',
        'http://proxy:99999',
        'http://',
        'http://user:sec\nret@proxy:8080',
    ]) {
        assert.equal(normalizeStealthProxy(bad), null, bad);
    }
});

test('session proxy config is a single URI for every scheme, and clears on the way out', () => {
    const socks = sessionProxyConfig(true, 'socks5://127.0.0.1:1080');
    assert.equal(socks.action, 'apply');
    // No "https=" map: Chromium uses one URI as the fallback for https and wss.
    assert.equal(socks.config.proxyRules, 'socks5://127.0.0.1:1080');
    assert.equal(socks.config.proxyRules.includes('='), false);
    assert.match(socks.config.proxyBypassRules, /localhost/);

    const httpProxy = sessionProxyConfig(true, 'http://proxy:8080');
    assert.equal(httpProxy.config.proxyRules, 'http://proxy:8080');

    const authed = sessionProxyConfig(true, 'http://user:secret@proxy.example:8080');
    assert.equal(authed.config.proxyRules, 'http://proxy.example:8080');
    assert.equal(authed.config.proxyRules.includes('secret'), false);
    assert.equal(authed.nodeProxyUrl, 'http://user:secret@proxy.example:8080');
    assert.equal(chromiumProxyRules(authed.nodeProxyUrl).includes('secret'), false);

    assert.deepEqual(sessionProxyConfig(true, ''), { action: 'clear', config: { proxyRules: '' } });
    assert.deepEqual(sessionProxyConfig(true, '   '), { action: 'clear', config: { proxyRules: '' } });
    assert.deepEqual(sessionProxyConfig(false, 'socks5://127.0.0.1:1080'), { action: 'clear', config: { proxyRules: '' } });
    assert.deepEqual(sessionProxyConfig(false, 'not a proxy'), { action: 'clear', config: { proxyRules: '' } });
    assert.deepEqual(sessionProxyConfig(true, 'not a proxy'), { action: 'skip' });
});

test('loopback is not tunneled', () => {
    assert.equal(isDirectHost('localhost'), true);
    assert.equal(isDirectHost('127.0.0.1'), true);
    assert.equal(isDirectHost('127.1.2.3'), true);
    assert.equal(isDirectHost('[::1]'), true);
    assert.equal(isDirectHost('::1'), true);
    assert.equal(isDirectHost('api.openai.com'), false);
    assert.equal(isDirectHost('192.168.1.1'), false);
    assert.equal(isDirectHost(''), false);
});

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.removeListener('error', reject);
            resolve(server.address().port);
        });
    });
}

function getBody(url, agent, { trapDns = false } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.get(url, {
            agent,
            ...(trapDns ? { lookup() { throw new Error('DNS leak'); } } : {}),
        }, (res) => {
            const chunks = [];
            res.on('data', (chunk) => chunks.push(chunk));
            res.on('end', () => resolve(Buffer.concat(chunks).toString()));
        });
        req.on('error', reject);
    });
}

test('HTTP CONNECT tunnels HTTPS-style requests and skips loopback', async (t) => {
    const seen = [];
    const target = http.createServer((_req, res) => { res.end('pong'); });
    const proxy = http.createServer((_req, res) => { res.writeHead(405); res.end(); });
    proxy.on('connect', (req, client, head) => {
        seen.push({ url: req.url, auth: req.headers['proxy-authorization'] || '' });
        const upstream = net.connect(target.address().port, '127.0.0.1', () => {
            client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
            if (head?.length) upstream.write(head);
            upstream.pipe(client);
            client.pipe(upstream);
        });
        const kill = () => { client.destroy(); upstream.destroy(); };
        upstream.on('error', kill);
        client.on('error', kill);
    });
    const targetPort = await listen(target);
    const proxyPort = await listen(proxy);
    const agents = createTunnelAgents(`http://user:secret@127.0.0.1:${proxyPort}`, { keepAlive: false, handshakeTimeoutMs: 2000 });
    t.after(() => {
        agents.http.destroy();
        agents.https.destroy();
        proxy.close();
        target.close();
    });

    const body = await getBody(`http://stealth-proxy.invalid:${targetPort}/ping`, agents.http, { trapDns: true });
    assert.equal(body, 'pong');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, `stealth-proxy.invalid:${targetPort}`);
    assert.equal(seen[0].auth, `Basic ${Buffer.from('user:secret').toString('base64')}`);

    // `host` often arrives as "name:port". The CONNECT line must not repeat the port.
    await new Promise((resolve, reject) => {
        agents.http.createConnection({
            host: `stealth-proxy.invalid:${targetPort}`,
            port: targetPort,
            lookup() { throw new Error('DNS leak'); },
        }, (err, socket) => {
            if (err) { reject(err); return; }
            socket.end();
            socket.resume();
            resolve();
        });
    });
    assert.equal(seen.length, 2);
    assert.equal(seen[1].url, `stealth-proxy.invalid:${targetPort}`);

    const direct = await getBody(`http://127.0.0.1:${targetPort}/ping`, agents.http);
    assert.equal(direct, 'pong');
    assert.equal(seen.length, 2, 'loopback must not go through the proxy');
});

test('SOCKS5 tunnels without a local DNS lookup', async (t) => {
    const seen = [];
    const target = http.createServer((_req, res) => { res.end('socks-ok'); });
    const targetPort = await listen(target);
    const server = net.createServer((socket) => {
        let buf = Buffer.alloc(0);
        let stage = 'greet';
        const onData = (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (stage === 'greet') {
                if (buf.length < 2 || buf.length < 2 + buf[1]) return;
                buf = buf.subarray(2 + buf[1]);
                socket.write(Buffer.from([0x05, 0x00]));
                stage = 'req';
            }
            if (stage !== 'req') return;
            if (buf.length < 5 || buf[3] !== 0x03) return;
            const len = buf[4];
            if (buf.length < 5 + len + 2) return;
            const host = buf.subarray(5, 5 + len).toString();
            const port = buf.readUInt16BE(5 + len);
            seen.push(`${host}:${port}`);
            buf = buf.subarray(5 + len + 2);
            stage = 'pipe';
            socket.off('data', onData);
            socket.pause();
            const upstream = net.connect(targetPort, '127.0.0.1', () => {
                socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
                if (buf.length) upstream.write(buf);
                socket.pipe(upstream);
                upstream.pipe(socket);
                socket.resume();
            });
            upstream.on('error', () => socket.destroy());
        };
        socket.on('data', onData);
        socket.on('error', () => {});
    });
    const proxyPort = await listen(server);
    const agents = createTunnelAgents(`socks5://127.0.0.1:${proxyPort}`, { keepAlive: false, handshakeTimeoutMs: 2000 });
    t.after(() => {
        agents.http.destroy();
        agents.https.destroy();
        server.close();
        target.close();
    });

    const body = await getBody(`http://stealth-proxy.invalid:${targetPort}/`, agents.http, { trapDns: true });
    assert.equal(body, 'socks-ok');
    assert.deepEqual(seen, [`stealth-proxy.invalid:${targetPort}`]);
});
