const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

test('il server di sviluppo non espone dati e sessioni', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'promemoria-router-'));
    const data = path.join(root, 'api', 'data');
    fs.mkdirSync(data, { recursive: true });
    fs.mkdirSync(path.join(data, 'sessions'), { mode: 0o700 });
    fs.writeFileSync(path.join(data, 'users.json'), '{"private":true}');
    fs.writeFileSync(path.join(data, 'sessions', 'sess_abc'), 'session-secret');
    fs.writeFileSync(path.join(root, 'index.html'), 'public');
    fs.copyFileSync(path.join(__dirname, '..', 'router.php'), path.join(root, 'router.php'));
    for (const file of ['index.php', 'lib.php']) {
        fs.copyFileSync(path.join(__dirname, '..', 'api', file), path.join(root, 'api', file));
    }
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const base = `http://127.0.0.1:${port}`;
    const server = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', root, path.join(root, 'router.php')], { stdio: 'ignore' });
    t.after(async () => {
        if (server.exitCode === null) {
            server.kill();
            await once(server, 'exit');
        }
        fs.rmSync(root, { recursive: true, force: true });
    });
    for (let i = 0; ; i++) {
        try { await fetch(base); break; } catch (error) {
            if (i === 50 || server.exitCode !== null) throw error;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
    }
    assert.equal((await fetch(`${base}/index.html`)).status, 200);
    const me = await fetch(`${base}/api/index.php?a=me`);
    assert.deepEqual(await me.json(), { authenticated: false });
    const sessionId = me.headers.get('set-cookie').split(';')[0].split('=')[1];
    for (const resource of ['/api/data/users.json', '/api/data/sessions/sess_abc', '/api/%64ata/users.json']) {
        assert.equal((await fetch(base + resource)).status, 404);
    }
    assert.equal((await fetch(`${base}/api/data/sessions/sess_${sessionId}`)).status, 404);
});
