const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const encode = value => Buffer.from(value).toString('base64url');

function authenticator() {
    const keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = keys.publicKey.export({ format: 'jwk' });
    const id = crypto.randomBytes(32);
    const cose = Buffer.concat([
        Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
        Buffer.from(jwk.x, 'base64url'), Buffer.from([0x22, 0x58, 0x20]),
        Buffer.from(jwk.y, 'base64url')
    ]);
    function client(type, challenge, origin) {
        return Buffer.from(JSON.stringify({ type, challenge, origin }));
    }
    return {
        id: encode(id),
        register(challenge, origin) {
            const data = Buffer.concat([
                crypto.createHash('sha256').update('127.0.0.1').digest(),
                Buffer.from([0x45, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose
            ]);
            const attestation = Buffer.concat([
                Buffer.from([0xa3, 0x63]), Buffer.from('fmt'), Buffer.from([0x64]), Buffer.from('none'),
                Buffer.from([0x67]), Buffer.from('attStmt'), Buffer.from([0xa0, 0x68]),
                Buffer.from('authData'), Buffer.from([0x58, data.length]), data
            ]);
            return { id: encode(id), clientDataJSON: encode(client('webauthn.create', challenge, origin)), attestationObject: encode(attestation) };
        },
        assertion(challenge, origin, count) {
            const data = Buffer.concat([crypto.createHash('sha256').update('127.0.0.1').digest(),
                Buffer.from([0x05, 0, 0, 0, count])]);
            const json = client('webauthn.get', challenge, origin);
            return {
                id: encode(id), clientDataJSON: encode(json), authenticatorData: encode(data),
                signature: encode(crypto.sign('sha256', Buffer.concat([data, crypto.createHash('sha256').update(json).digest()]), keys.privateKey))
            };
        }
    };
}

test('sessioni persistenti isolate, sblocco e logout', async t => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'promemoria-test-'));
    const root = path.join(tmp, 'www');
    const api = path.join(root, 'promemoria', 'api');
    const sessions = path.join(api, 'data', 'sessions');
    const otherApi = path.join(root, 'other', 'api');
    fs.mkdirSync(api, { recursive: true });
    fs.mkdirSync(otherApi, { recursive: true });
    for (const file of ['index.php', 'lib.php']) {
        fs.copyFileSync(path.join(__dirname, '..', 'api', file), path.join(api, file));
        fs.copyFileSync(path.join(__dirname, '..', 'api', file), path.join(otherApi, file));
    }
    const router = path.join(tmp, 'router.php');
    fs.writeFileSync(router, `<?php
$root = $_SERVER['DOCUMENT_ROOT'];
if (isset($_SERVER['HTTP_X_TEST_HTTPS'])) $_SERVER['HTTPS'] = 'on';
if (isset($_SERVER['HTTP_X_TEST_OTHER_APP'])) {
    $_SERVER['SCRIPT_NAME'] = '/other/api/index.php';
    require $root . '/other/api/index.php';
} else {
    require $root . '/promemoria/api/index.php';
}`);
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const env = { ...process.env };
    delete env.PROMEMORIA_SESSION_PATH;
    const server = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', root, router], {
        env, stdio: 'ignore'
    });
    t.after(async () => {
        if (server.exitCode === null) {
            server.kill();
            await once(server, 'exit');
        }
        fs.rmSync(tmp, { recursive: true, force: true });
    });
    for (let i = 0; ; i++) {
        try { await fetch(origin); break; } catch (error) {
            if (i === 50 || server.exitCode !== null) throw error;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
    let cookie = '';
    async function request(action, method = 'GET', body, explicitCookie, extraHeaders = {}) {
        const response = await fetch(`${origin}/promemoria/api/index.php?a=${action}`, {
            method, headers: { Cookie: explicitCookie ?? cookie, ...extraHeaders, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined
        });
        const header = response.headers.get('set-cookie');
        if (header) cookie = header.split(';')[0];
        return { status: response.status, data: await response.json(), cookie: header };
    }
    async function register(name, key) {
        const options = await request('register-options', 'POST', { username: name });
        assert.equal(options.status, 200);
        const result = await request('register-verify', 'POST', { credential: key.register(options.data.challenge, origin) });
        assert.equal(result.status, 200);
        return result;
    }
    const alice = authenticator();
    const bob = authenticator();
    let result = await request('me', 'GET', undefined, '', { 'X-Test-Https': '1' });
    assert.match(result.cookie, /secure/i);
    assert.match(fs.readFileSync(path.join(api, 'data', '.htaccess'), 'utf8'), /Require all denied/);
    fs.chmodSync(sessions, 0o755);
    result = await request('me', 'GET', undefined, '');
    assert.equal(result.status, 500);
    assert.match(result.data.error, /non sicura/);
    fs.chmodSync(sessions, 0o700);
    const otherData = path.join(otherApi, 'data');
    const otherSessions = path.join(otherData, 'sessions');
    fs.mkdirSync(otherData);
    fs.symlinkSync(sessions, otherSessions);
    result = await request('me', 'GET', undefined, '', { 'X-Test-Other-App': '1' });
    assert.equal(result.status, 500);
    fs.unlinkSync(otherSessions);
    result = await request('me', 'GET', undefined, '', { 'X-Test-Other-App': '1' });
    assert.equal(result.status, 200);
    assert.ok(fs.statSync(otherSessions).isDirectory());
    assert.equal(fs.statSync(sessions).mode & 0o777, 0o700);
    cookie = '';
    result = await register('alice', alice);
    assert.match(result.cookie, /Max-Age=2592000/i);
    assert.match(result.cookie, /path=\/promemoria\/api\//i);
    assert.match(result.cookie, /httponly/i);
    assert.match(result.cookie, /samesite=strict/i);
    assert.doesNotMatch(result.cookie, /domain=/i);
    const aliceId = result.data.userId;
    const aliceCookie = cookie;
    const sessionId = aliceCookie.split('=')[1];
    const sessionFile = path.join(sessions, `sess_${sessionId}`);
    const expires = fs.readFileSync(sessionFile, 'utf8').match(/expires\|i:(\d+);/)[1];
    result = await request('me');
    assert.deepEqual(result.data, { authenticated: true, username: 'alice' });

    cookie = '';
    result = await register('bobby', bob);
    const bobId = result.data.userId;
    const vault = { iv: encode(crypto.randomBytes(12)), data: encode('ciphertext') };
    result = await request('vault', 'PUT', vault, undefined, { 'X-Promemoria-User': aliceId });
    assert.equal(result.status, 409);
    result = await request('vault', 'PUT', vault, undefined, { 'X-Promemoria-User': bobId });
    assert.equal(result.status, 200);
    cookie = aliceCookie;
    let options = await request('unlock-options', 'POST', {});
    assert.deepEqual(options.data.allowCredentials, [{ type: 'public-key', id: alice.id }]);
    result = await request('unlock-verify', 'POST', { credential: bob.assertion(options.data.challenge, origin, 1) });
    assert.equal(result.status, 401);
    options = await request('unlock-options', 'POST', {});
    result = await request('unlock-verify', 'POST', { credential: alice.assertion(options.data.challenge, origin, 1) });
    assert.equal(result.status, 200);
    assert.equal(result.data.username, 'alice');
    assert.equal(result.cookie, null);
    assert.match(fs.readFileSync(sessionFile, 'utf8'), new RegExp(`expires\\|i:${expires};`));

    const content = fs.readFileSync(sessionFile, 'utf8');
    fs.writeFileSync(sessionFile, content.replace(/expires\|i:\d+;/, 'expires|i:1;'));
    result = await request('me');
    assert.deepEqual(result.data, { authenticated: false });
    assert.equal((await request('unlock-options', 'POST', {})).status, 401);
    options = await request('login-options', 'POST', {});
    result = await request('login-verify', 'POST', { credential: alice.assertion(options.data.challenge, origin, 2) });
    assert.equal(result.status, 200);
    const activeCookie = cookie;
    result = await request('logout', 'POST', {});
    assert.match(result.cookie, /Max-Age=0/i);
    assert.match(result.cookie, /path=\/promemoria\/api\//i);
    result = await request('me', 'GET', undefined, activeCookie);
    assert.deepEqual(result.data, { authenticated: false });
    assert.equal((await request('vault', 'GET', undefined, activeCookie)).status, 401);
});
