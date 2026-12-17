const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const script = fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8');
const authScript = fs.readFileSync(path.join(__dirname, '..', 'auth.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(auth, storage = {}) {
    class Element {
        constructor() {
            this.hidden = false; this.textContent = ''; this.disabled = false; this.events = {}; this.value = '';
            this.dataset = {}; this.attributes = {};
            const classes = new Set();
            this.classList = {
                add: name => classes.add(name),
                remove: name => classes.delete(name),
                toggle: name => classes.has(name) ? (classes.delete(name), false) : (classes.add(name), true),
                contains: name => classes.has(name)
            };
        }
        addEventListener(name, fn) { this.events[name] = fn; }
        querySelectorAll() { return buttons; }
        setAttribute(name, value) { this.attributes[name] = value; }
        removeAttribute(name) { delete this.attributes[name]; }
        focus() {}
        reset() {}
        appendChild() {}
    }
    const ids = ['auth', 'auth-form', 'auth-username', 'auth-status', 'recognized-user', 'auth-login',
        'auth-register', 'auth-logout', 'auth-retry', 'logout', 'current-user', 'sync-error', 'modal',
        'task-form', 'task-text', 'open-modal', 'cancel-modal', 'area-do', 'area-schedule', 'area-delegate', 'area-delete',
        'nav-toggle', 'sidebar-scrim', 'search-input', 'clear-search', 'search-status'];
    const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
    const buttons = ['auth-login', 'auth-logout', 'auth-retry'].map(id => elements[id]);
    const classes = new Set();
    const container = new Element();
    const document = {
        getElementById: id => elements[id],
        querySelector: () => container,
        querySelectorAll: () => [],
        addEventListener() {},
        body: { classList: {
            add: c => classes.add(c),
            remove: c => classes.delete(c),
            toggle: (c, force) => force === undefined
                ? (classes.has(c) ? (classes.delete(c), false) : (classes.add(c), true))
                : (force ? classes.add(c) : classes.delete(c), force),
            contains: c => classes.has(c)
        } }
    };
    const location = { reload() { location.reloaded = true; } };
    const context = { Auth: auth, document, location, localStorage: { getItem: key => storage[key] ?? null, removeItem: key => { delete storage[key]; } }, setTimeout, clearTimeout, structuredClone };
    vm.runInNewContext(script, context);
    return { elements, classes, location, context };
}

test('avvio con sessione valida: nome visibile, dati bloccati fino alla passkey', async () => {
    const calls = [];
    const ui = setup({
        me: async () => ({ authenticated: true, username: 'Alice' }),
        login: async unlock => { calls.push(unlock); return 'Alice'; },
        loadVault: async () => { calls.push('vault'); return null; }
    });
    await tick();
    assert.match(ui.elements['recognized-user'].textContent, /Alice/);
    assert.equal(ui.elements['auth-register'].hidden, true);
    assert.equal(ui.classes.has('authenticated'), false);
    assert.deepEqual(calls, []);
    await ui.elements['auth-login'].events.click();
    assert.deepEqual(calls, [true, 'vault']);
    assert.equal(ui.classes.has('authenticated'), true);
    assert.match(ui.elements['current-user'].textContent, /Alice/);
});

test('sessione assente o scaduta e server non raggiungibile', async () => {
    const expired = setup({ me: async () => ({ authenticated: false }) });
    const offline = setup({ me: async () => { throw new Error('Server non raggiungibile'); } });
    await tick();
    assert.match(expired.elements['auth-status'].textContent, /assente o scaduta/);
    assert.equal(expired.elements['auth-register'].hidden, false);
    assert.equal(expired.classes.has('authenticated'), false);
    assert.match(offline.elements['auth-status'].textContent, /non raggiungibile/);
    assert.equal(offline.elements['auth-login'].hidden, true);
    assert.equal(offline.elements['auth-retry'].hidden, false);
    assert.equal(offline.classes.has('authenticated'), false);
});

test('logout fallito non è presentato come riuscito', async () => {
    const ui = setup({
        me: async () => ({ authenticated: true, username: 'Alice' }),
        logout: async () => { throw new Error('Server non raggiungibile'); }
    });
    await tick();
    await ui.elements['auth-logout'].events.click();
    assert.equal(ui.location.reloaded, undefined);
    assert.match(ui.elements['auth-status'].textContent, /non raggiungibile/);
});

test('logout non cancella modifiche non salvate', async () => {
    let logoutCalled = false;
    const ui = setup({
        me: async () => ({ authenticated: true, username: 'Alice' }),
        login: async () => 'Alice',
        loadVault: async () => null,
        saveVault: async () => { throw new Error('Rete non disponibile'); },
        logout: async () => { logoutCalled = true; }
    });
    await tick();
    await ui.elements['auth-login'].events.click();
    // Evita il rendering DOM: interessa il comportamento della coda di salvataggio.
    vm.runInNewContext("renderTasks = () => {}; addTask('Promemoria', 'do');", ui.context);
    await ui.elements.logout.events.click();
    assert.equal(logoutCalled, false);
    assert.equal(ui.location.reloaded, undefined);
    assert.match(ui.elements['sync-error'].textContent, /non salvati/);
});

test('logout dalla schermata bloccata richiede conferma al server', async () => {
    let logoutCalled = false;
    const ui = setup({
        me: async () => ({ authenticated: true, username: 'Alice' }),
        logout: async () => { logoutCalled = true; }
    });
    await tick();
    await ui.elements['auth-logout'].events.click();
    assert.equal(logoutCalled, true);
    assert.equal(ui.location.reloaded, true);
});

test('ricerca promemoria ignora maiuscole e accenti', async () => {
    const ui = setup({ me: async () => ({ authenticated: false }) });
    await tick();
    const matches = vm.runInNewContext(
        "searchQuery = 'citta'; [taskMatchesSearch({ text: 'Andare in città' }), taskMatchesSearch({ text: 'Telefonare' })]",
        ui.context
    );
    assert.deepEqual([...matches], [true, false]);
});

test('verifica della sessione invia cookie same-origin senza cache', async () => {
    let request;
    const context = {
        TextEncoder,
        fetch: async (url, options) => {
            request = { url, options };
            return { ok: true, json: async () => ({ authenticated: false }) };
        }
    };
    vm.runInNewContext(`${authScript}; globalThis.auth = Auth;`, context);
    await context.auth.me();
    assert.equal(request.url, 'api/index.php?a=me');
    assert.equal(request.options.credentials, 'same-origin');
    assert.equal(request.options.cache, 'no-store');
});

test('lo sblocco lega il vault all’utente verificato', async () => {
    const calls = [];
    const bytes = new Uint8Array(32);
    const encoded = Buffer.from(bytes).toString('base64url');
    const context = {
        TextEncoder, TextDecoder, crypto: webcrypto, atob, btoa,
        window: { PublicKeyCredential: function () {}, isSecureContext: true },
        navigator: { credentials: { get: async ({ publicKey }) => {
            assert.equal(publicKey.allowCredentials[0].type, 'public-key');
            return {
                rawId: bytes, response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes },
                getClientExtensionResults: () => ({ prf: { results: { first: bytes } } })
            };
        } } },
        fetch: async (url, options) => {
            calls.push({ url, options });
            let data = {};
            if (url.endsWith('unlock-options')) data = { challenge: encoded, allowCredentials: [{ type: 'public-key', id: encoded }] };
            if (url.endsWith('unlock-verify')) data = { username: 'Alice', userId: 'alice-id' };
            return { ok: true, json: async () => data };
        }
    };
    vm.runInNewContext(`${authScript}; globalThis.auth = Auth;`, context);
    assert.equal(await context.auth.login(true), 'Alice');
    await context.auth.saveVault({ do: [] });
    assert.equal(calls.at(-1).options.headers['X-Promemoria-User'], 'alice-id');
});

test('vault precedente con soli quadranti: promemoria caricati, lavoro vuoto', async () => {
    const ui = setup({
        me: async () => ({ authenticated: true, username: 'Alice' }),
        login: async () => 'Alice',
        loadVault: async () => ({ do: [{ id: '1', text: 'Prova', completed: false }], schedule: [], delegate: [], delete: [] })
    });
    await tick();
    await ui.elements['auth-login'].events.click();
    const summary = vm.runInNewContext("tasks.do.length + '/' + work.tasks.length + '/' + work.calls.length", ui.context);
    assert.equal(summary, '1/0/0');
});

test('dati locali di Giornata Leggera importati una volta nel vault v2', async () => {
    let saved = null;
    const storage = {
        'giornata-leggera-v1': JSON.stringify({
            tasks: [{ id: 'a', title: 'Attività', section: 'oggi', done: false, createdAt: 1 }],
            calls: [{ id: 'b', name: 'Call', when: '2026-12-17T10:00' }],
            checks: {}, checkDate: '2026-12-17'
        })
    };
    const ui = setup({
        me: async () => ({ authenticated: true, username: 'Alice' }),
        login: async () => 'Alice',
        loadVault: async () => null,
        saveVault: async value => { saved = value; }
    }, storage);
    await tick();
    await ui.elements['auth-login'].events.click();
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(saved.version, 2);
    assert.equal(saved.work.tasks.length, 1);
    assert.equal(saved.work.calls.length, 1);
    assert.equal(saved.work.importedLocal, true);
    assert.ok(storage['giornata-leggera-v1'], 'la copia locale originale resta');
});
