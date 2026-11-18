const Auth = (() => {
    const API = 'api/index.php';
    const PRF_SALT = new TextEncoder().encode('promemoria-eisenhower-vault-v1');
    let key = null;

    const toB64u = buf => {
        const bytes = new Uint8Array(buf);
        let bin = '';
        bytes.forEach(b => { bin += String.fromCharCode(b); });
        return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    const fromB64u = str => {
        const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
        return Uint8Array.from(bin, c => c.charCodeAt(0));
    };

    async function api(action, method = 'GET', payload) {
        const response = await fetch(`${API}?a=${action}`, {
            method,
            credentials: 'same-origin',
            headers: payload === undefined ? {} : { 'Content-Type': 'application/json' },
            body: payload === undefined ? undefined : JSON.stringify(payload)
        });
        let data = {};
        try { data = await response.json(); } catch { /* risposta non JSON */ }
        if (!response.ok) {
            const error = new Error(data.error || 'Errore del server');
            error.status = response.status;
            throw error;
        }
        return data;
    }

    function assertSupport() {
        if (!window.PublicKeyCredential || !window.isSecureContext) {
            throw new Error('Le passkey richiedono un browser moderno e una connessione HTTPS.');
        }
    }

    async function deriveKey(secret) {
        const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
        key = await crypto.subtle.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: new TextEncoder().encode('promemoria-vault-key') },
            material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
        );
    }

    const prfError = () => new Error('Questa passkey non supporta la cifratura (estensione PRF). Usa un dispositivo o un gestore di passkey più recente.');

    async function register(username) {
        assertSupport();
        const o = await api('register-options', 'POST', { username });
        let credential;
        try {
            credential = await navigator.credentials.create({
                publicKey: {
                    challenge: fromB64u(o.challenge),
                    rp: o.rp,
                    user: { id: fromB64u(o.user.id), name: o.user.name, displayName: o.user.displayName },
                    pubKeyCredParams: o.pubKeyCredParams,
                    authenticatorSelection: o.authenticatorSelection,
                    attestation: o.attestation,
                    timeout: o.timeout,
                    extensions: { prf: { eval: { first: PRF_SALT } } }
                }
            });
        } catch (e) { throw describeWebAuthnError(e); }
        const prf = credential.getClientExtensionResults().prf;
        if (!prf || !prf.enabled) throw prfError();

        await api('register-verify', 'POST', {
            credential: {
                id: toB64u(credential.rawId),
                clientDataJSON: toB64u(credential.response.clientDataJSON),
                attestationObject: toB64u(credential.response.attestationObject)
            }
        });

        let secret = prf.results && prf.results.first;
        if (!secret) {
            // Alcuni autenticatori restituiscono il secret PRF solo in fase di autenticazione
            let assertion;
            try {
                assertion = await navigator.credentials.get({
                    publicKey: {
                        challenge: crypto.getRandomValues(new Uint8Array(32)),
                        rpId: o.rp.id,
                        allowCredentials: [{ type: 'public-key', id: credential.rawId }],
                        userVerification: 'required',
                        extensions: { prf: { eval: { first: PRF_SALT } } }
                    }
                });
            } catch (e) { throw describeWebAuthnError(e); }
            const results = assertion.getClientExtensionResults().prf;
            secret = results && results.results && results.results.first;
        }
        if (!secret) throw prfError();
        await deriveKey(secret);
        return o.user.name;
    }

    async function login() {
        assertSupport();
        const o = await api('login-options', 'POST', {});
        let assertion;
        try {
            assertion = await navigator.credentials.get({
                publicKey: {
                    challenge: fromB64u(o.challenge),
                    rpId: o.rpId,
                    userVerification: o.userVerification,
                    timeout: o.timeout,
                    extensions: { prf: { eval: { first: PRF_SALT } } }
                }
            });
        } catch (e) { throw describeWebAuthnError(e); }
        const prf = assertion.getClientExtensionResults().prf;
        const secret = prf && prf.results && prf.results.first;
        if (!secret) throw prfError();

        const r = assertion.response;
        const result = await api('login-verify', 'POST', {
            credential: {
                id: toB64u(assertion.rawId),
                clientDataJSON: toB64u(r.clientDataJSON),
                authenticatorData: toB64u(r.authenticatorData),
                signature: toB64u(r.signature)
            }
        });
        await deriveKey(secret);
        return result.username;
    }

    function describeWebAuthnError(error) {
        if (error && error.name === 'NotAllowedError') return new Error('Operazione annullata o scaduta.');
        if (error && error.name === 'InvalidStateError') return new Error('Questa passkey è già registrata.');
        return error instanceof Error ? error : new Error('Errore passkey');
    }

    async function logout() {
        key = null;
        try { await api('logout', 'POST', {}); } catch { /* sessione già chiusa */ }
    }

    async function encrypt(value) {
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
        return { iv: toB64u(iv), data: toB64u(data) };
    }

    async function decrypt(vault) {
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64u(vault.iv) }, key, fromB64u(vault.data));
        return JSON.parse(new TextDecoder().decode(plain));
    }

    return {
        register, login, logout,
        loadVault: async () => {
            const { vault } = await api('vault');
            return vault ? decrypt(vault) : null;
        },
        saveVault: async value => api('vault', 'PUT', await encrypt(value))
    };
})();
