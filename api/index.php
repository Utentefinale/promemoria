<?php
declare(strict_types=1);

require __DIR__ . '/lib.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

const SESSION_LIFETIME = 30 * 24 * 60 * 60;

function respond(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function start_session(): void
{
    ensure_data_dir();
    $cookiePath = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'])), '/') . '/';
    $path = DATA_DIR . '/sessions';
    if (!is_dir($path) && !@mkdir($path, 0700) && !is_dir($path)) {
        error_log('Impossibile creare la directory privata delle sessioni: ' . $path);
        throw new ApiError('Directory privata delle sessioni non disponibile', 500);
    }
    clearstatcache(true, $path);
    $directory = realpath($path);
    $permissions = fileperms($path);
    // Su Windows/IIS fileperms non riflette le ACL: il controllo POSIX vale solo fuori da Windows
    if (is_link($path) || !$directory || !is_dir($path) || !is_writable($path)
        || $permissions === false || (PHP_OS_FAMILY !== 'Windows' && ($permissions & 0077) !== 0)) {
        throw new ApiError('Directory privata delle sessioni non disponibile o non sicura', 500);
    }
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    foreach ([
        'session.save_handler' => 'files',
        'session.use_strict_mode' => '1',
        'session.use_only_cookies' => '1',
        'session.use_trans_sid' => '0',
        'session.gc_maxlifetime' => (string) SESSION_LIFETIME,
        'session.gc_probability' => '1',
        'session.gc_divisor' => '1000',
        'session.cookie_domain' => '',
    ] as $setting => $value) {
        if (ini_set($setting, $value) === false) throw new ApiError('Configurazione sessione non disponibile', 500);
    }
    if (session_save_path($directory) === false
        || !session_set_cookie_params(['lifetime' => SESSION_LIFETIME, 'path' => $cookiePath, 'domain' => '', 'secure' => $secure, 'httponly' => true, 'samesite' => 'Strict'])
        || session_name('promemoria_' . substr(hash('sha256', $cookiePath), 0, 16)) === false) {
        throw new ApiError('Configurazione sessione non disponibile', 500);
    }
    if (!session_start()) throw new ApiError('Sessione non disponibile', 500);
    if (isset($_SESSION['uid']) && (!isset($_SESSION['expires']) || $_SESSION['expires'] <= time())) {
        $_SESSION = [];
    }
}

function body(): array
{
    $raw = file_get_contents('php://input', false, null, 0, MAX_VAULT_BYTES + 4096);
    $data = json_decode((string) $raw, true);
    if (!is_array($data)) throw new ApiError('JSON non valido');
    return $data;
}

function require_user(): array
{
    $id = $_SESSION['uid'] ?? null;
    $user = $id ? (read_users()['users'][$id] ?? null) : null;
    if (!$user) throw new ApiError('Non autenticato', 401);
    return $user;
}

function require_vault_user(): array
{
    $user = require_user();
    $expected = $_SERVER['HTTP_X_PROMEMORIA_USER'] ?? '';
    if (!is_string($expected) || !hash_equals($user['id'], $expected)) {
        throw new ApiError('La sessione è cambiata. Accedi di nuovo prima di salvare.', 409);
    }
    return $user;
}

function new_challenge(string $type, array $extra = []): string
{
    $challenge = b64u_encode(random_bytes(32));
    $_SESSION['challenge'] = ['value' => $challenge, 'type' => $type, 'exp' => time() + CHALLENGE_TTL] + $extra;
    return $challenge;
}

function take_challenge(string $type): array
{
    $c = $_SESSION['challenge'] ?? null;
    unset($_SESSION['challenge']);
    if (!is_array($c) || $c['type'] !== $type || $c['exp'] < time()) throw new ApiError('Challenge scaduta, riprova');
    return $c;
}

function login_session(string $userId): void
{
    if (!session_regenerate_id(true)) throw new ApiError('Sessione non disponibile', 500);
    $_SESSION = [];
    $_SESSION['uid'] = $userId;
    $_SESSION['expires'] = time() + SESSION_LIFETIME;
}

try {
    $method = $_SERVER['REQUEST_METHOD'];
    $action = (string) ($_GET['a'] ?? '');
    if ($method !== 'GET') {
        // Content-Type JSON forza il preflight CORS: difesa aggiuntiva contro CSRF oltre a SameSite=Strict
        if (stripos($_SERVER['CONTENT_TYPE'] ?? '', 'application/json') !== 0) throw new ApiError('Content-Type non valido', 415);
    }
    start_session();

    switch ($method . ' ' . $action) {
        case 'POST register-options':
            $username = trim((string) (body()['username'] ?? ''));
            if (!preg_match('/^[\p{L}\p{N}_.-]{3,32}$/u', $username)) {
                throw new ApiError('Il nome utente deve avere 3-32 caratteri (lettere, numeri, _ . -)');
            }
            foreach (read_users()['users'] as $u) {
                if (mb_strtolower($u['username']) === mb_strtolower($username)) throw new ApiError('Nome utente già in uso', 409);
            }
            $userId = b64u_encode(random_bytes(16));
            $challenge = new_challenge('register', ['username' => $username, 'userId' => $userId]);
            respond([
                'challenge' => $challenge,
                'rp' => ['name' => 'Matrice di Eisenhower', 'id' => rp_id()],
                'user' => ['id' => $userId, 'name' => $username, 'displayName' => $username],
                'pubKeyCredParams' => [['type' => 'public-key', 'alg' => -7], ['type' => 'public-key', 'alg' => -257]],
                'authenticatorSelection' => ['residentKey' => 'required', 'requireResidentKey' => true, 'userVerification' => 'required'],
                'attestation' => 'none',
                'timeout' => 120000,
            ]);

        case 'POST register-verify':
            $c = take_challenge('register');
            $cred = verify_registration(body()['credential'] ?? [], $c['value']);
            with_users(function (array &$db) use ($c, $cred) {
                foreach ($db['users'] as $u) {
                    if (mb_strtolower($u['username']) === mb_strtolower($c['username'])) throw new ApiError('Nome utente già in uso', 409);
                    foreach ($u['credentials'] as $existing) {
                        if ($existing['id'] === $cred['id']) throw new ApiError('Passkey già registrata', 409);
                    }
                }
                $db['users'][$c['userId']] = [
                    'id' => $c['userId'],
                    'username' => $c['username'],
                    'createdAt' => gmdate('c'),
                    'credentials' => [$cred],
                ];
            });
            login_session($c['userId']);
            respond(['ok' => true, 'username' => $c['username'], 'userId' => $c['userId']]);

        case 'POST login-options':
            respond([
                'challenge' => new_challenge('login'),
                'rpId' => rp_id(),
                'userVerification' => 'required',
                'timeout' => 120000,
            ]);

        case 'POST unlock-options':
            $user = require_user();
            respond([
                'challenge' => new_challenge('unlock', ['userId' => $user['id']]),
                'rpId' => rp_id(),
                'userVerification' => 'required',
                'allowCredentials' => array_map(
                    fn(array $credential) => ['type' => 'public-key', 'id' => $credential['id']],
                    $user['credentials']
                ),
                'timeout' => 120000,
            ]);

        case 'POST unlock-verify':
        case 'POST login-verify':
            $unlock = $action === 'unlock-verify';
            $userId = $unlock ? require_user()['id'] : null;
            $c = take_challenge($unlock ? 'unlock' : 'login');
            if ($unlock && $c['userId'] !== $userId) throw new ApiError('Sessione non valida', 401);
            $cred = body()['credential'] ?? [];
            $credId = (string) ($cred['id'] ?? '');
            $found = null;
            foreach (read_users()['users'] as $u) {
                foreach ($u['credentials'] as $stored) {
                    if (hash_equals($stored['id'], $credId)) $found = [$u, $stored];
                }
            }
            if (!$found || ($unlock && $found[0]['id'] !== $userId)) throw new ApiError('Passkey non registrata per questo utente', 401);
            [$user, $stored] = $found;
            $count = verify_assertion($cred, $stored, $c['value']);
            with_users(function (array &$db) use ($user, $stored, $count) {
                foreach ($db['users'][$user['id']]['credentials'] as &$cr) {
                    if ($cr['id'] === $stored['id']) $cr['signCount'] = $count;
                }
            });
            if (!$unlock) login_session($user['id']);
            respond(['ok' => true, 'username' => $user['username'], 'userId' => $user['id']]);

        case 'GET me':
            $id = $_SESSION['uid'] ?? null;
            $user = $id ? (read_users()['users'][$id] ?? null) : null;
            respond($user ? ['authenticated' => true, 'username' => $user['username']] : ['authenticated' => false]);

        case 'POST logout':
            $_SESSION = [];
            if (!session_destroy()) throw new ApiError('Logout non riuscito', 500);
            $params = session_get_cookie_params();
            setcookie(session_name(), '', [
                'expires' => time() - 3600, 'path' => $params['path'],
                'domain' => $params['domain'], 'secure' => $params['secure'],
                'httponly' => $params['httponly'], 'samesite' => $params['samesite']
            ]);
            respond(['ok' => true]);

        case 'GET vault':
            $user = require_vault_user();
            $path = vault_path($user['id']);
            respond(['vault' => is_file($path) ? read_json($path, []) : null]);

        case 'PUT vault':
            $user = require_vault_user();
            $data = body();
            $iv = $data['iv'] ?? null;
            $blob = $data['data'] ?? null;
            if (!is_string($iv) || !is_string($blob) || strlen($iv) !== 16 || $blob === '' || strlen($blob) > MAX_VAULT_BYTES) {
                throw new ApiError('Dati cifrati non validi');
            }
            b64u_decode($iv);
            b64u_decode($blob);
            ensure_data_dir();
            $vault = ['iv' => $iv, 'data' => $blob, 'updatedAt' => gmdate('c')];
            write_json_atomic(vault_path($user['id']), $vault);
            respond(['ok' => true, 'updatedAt' => $vault['updatedAt']]);

        default:
            throw new ApiError('Endpoint non trovato', 404);
    }
} catch (ApiError $e) {
    respond(['error' => $e->getMessage()], $e->status);
} catch (Throwable $e) {
    error_log($e->getMessage());
    respond(['error' => 'Errore interno'], 500);
}
