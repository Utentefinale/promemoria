<?php
declare(strict_types=1);

require __DIR__ . '/lib.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function respond(array $data, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

function start_session(): void
{
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'secure' => $secure, 'httponly' => true, 'samesite' => 'Strict']);
    session_name('promemoria_sid');
    session_start();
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
    session_regenerate_id(true);
    $_SESSION['uid'] = $userId;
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
            respond(['ok' => true, 'username' => $c['username']]);

        case 'POST login-options':
            respond([
                'challenge' => new_challenge('login'),
                'rpId' => rp_id(),
                'userVerification' => 'required',
                'timeout' => 120000,
            ]);

        case 'POST login-verify':
            $c = take_challenge('login');
            $cred = body()['credential'] ?? [];
            $credId = (string) ($cred['id'] ?? '');
            $found = null;
            foreach (read_users()['users'] as $u) {
                foreach ($u['credentials'] as $stored) {
                    if (hash_equals($stored['id'], $credId)) $found = [$u, $stored];
                }
            }
            if (!$found) throw new ApiError('Passkey non registrata', 401);
            [$user, $stored] = $found;
            $count = verify_assertion($cred, $stored, $c['value']);
            with_users(function (array &$db) use ($user, $stored, $count) {
                foreach ($db['users'][$user['id']]['credentials'] as &$cr) {
                    if ($cr['id'] === $stored['id']) $cr['signCount'] = $count;
                }
            });
            login_session($user['id']);
            respond(['ok' => true, 'username' => $user['username']]);

        case 'GET me':
            $id = $_SESSION['uid'] ?? null;
            $user = $id ? (read_users()['users'][$id] ?? null) : null;
            respond($user ? ['authenticated' => true, 'username' => $user['username']] : ['authenticated' => false]);

        case 'POST logout':
            $_SESSION = [];
            session_destroy();
            respond(['ok' => true]);

        case 'GET vault':
            $user = require_user();
            $path = vault_path($user['id']);
            respond(['vault' => is_file($path) ? read_json($path, []) : null]);

        case 'PUT vault':
            $user = require_user();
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
