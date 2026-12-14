<?php
declare(strict_types=1);

const DATA_DIR = __DIR__ . '/data';
const MAX_VAULT_BYTES = 2 * 1024 * 1024;
const CHALLENGE_TTL = 300;

class ApiError extends Exception
{
    public function __construct(string $message, public int $status = 400)
    {
        parent::__construct($message);
    }
}

function b64u_encode(string $bin): string
{
    return rtrim(strtr(base64_encode($bin), '+/', '-_'), '=');
}

function b64u_decode(string $str): string
{
    if (!preg_match('/^[A-Za-z0-9_-]*$/', $str)) throw new ApiError('Base64url non valido');
    $bin = base64_decode(strtr($str, '-_', '+/'), true);
    if ($bin === false) throw new ApiError('Base64url non valido');
    return $bin;
}

/* ---------- Storage JSON ---------- */

function ensure_data_dir(): void
{
    foreach ([DATA_DIR, DATA_DIR . '/vaults'] as $dir) {
        if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) throw new ApiError('Storage non disponibile', 500);
    }
    $htaccess = DATA_DIR . '/.htaccess';
    if (!file_exists($htaccess)) {
        $tmp = DATA_DIR . '/.htaccess-' . bin2hex(random_bytes(6)) . '.tmp';
        $rules = "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n";
        if (file_put_contents($tmp, $rules, LOCK_EX) !== strlen($rules) || !rename($tmp, $htaccess)) {
            if (is_file($tmp)) unlink($tmp);
            throw new ApiError('Protezione storage non disponibile', 500);
        }
    }
    if (!is_file($htaccess) || !is_readable($htaccess)) {
        throw new ApiError('Protezione storage non disponibile', 500);
    }
    // IIS (Aruba Windows) ignora .htaccess: serve web.config per negare l'accesso web ai dati
    $webConfig = DATA_DIR . '/web.config';
    if (!file_exists($webConfig)) {
        $rules = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<configuration><system.webServer><authorization><deny users=\"*\" /></authorization></system.webServer></configuration>\n";
        if (@file_put_contents($webConfig, $rules, LOCK_EX) !== strlen($rules)) {
            throw new ApiError('Protezione storage non disponibile', 500);
        }
    }
}

function read_json(string $path, array $default): array
{
    if (!is_file($path)) return $default;
    $data = json_decode((string) file_get_contents($path), true);
    return is_array($data) ? $data : $default;
}

function write_json_atomic(string $path, array $data): void
{
    $tmp = $path . '.' . bin2hex(random_bytes(6)) . '.tmp';
    if (file_put_contents($tmp, json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE), LOCK_EX) === false) {
        throw new ApiError('Scrittura non riuscita', 500);
    }
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        throw new ApiError('Scrittura non riuscita', 500);
    }
}

/** Esegue $fn(array &$users) sotto lock esclusivo e salva $users se $fn non lancia eccezioni. */
function with_users(callable $fn): mixed
{
    ensure_data_dir();
    $lock = fopen(DATA_DIR . '/users.lock', 'c');
    if (!$lock || !flock($lock, LOCK_EX)) throw new ApiError('Storage non disponibile', 500);
    try {
        $path = DATA_DIR . '/users.json';
        $users = read_json($path, ['users' => []]);
        $result = $fn($users);
        write_json_atomic($path, $users);
        return $result;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function read_users(): array
{
    ensure_data_dir();
    return read_json(DATA_DIR . '/users.json', ['users' => []]);
}

function vault_path(string $userId): string
{
    if (!preg_match('/^[A-Za-z0-9_-]{16,64}$/', $userId)) throw new ApiError('Utente non valido', 400);
    return DATA_DIR . '/vaults/' . $userId . '.json';
}

/* ---------- CBOR / COSE ---------- */

function cbor_decode(string $data, int &$offset = 0): mixed
{
    $len = strlen($data);
    if ($offset >= $len) throw new ApiError('CBOR non valido');
    $initial = ord($data[$offset++]);
    $major = $initial >> 5;
    $info = $initial & 0x1f;
    if ($info < 24) {
        $value = $info;
    } elseif ($info >= 24 && $info <= 27) {
        $size = 1 << ($info - 24);
        if ($offset + $size > $len) throw new ApiError('CBOR non valido');
        $value = 0;
        for ($i = 0; $i < $size; $i++) $value = ($value << 8) | ord($data[$offset + $i]);
        $offset += $size;
    } else {
        throw new ApiError('CBOR non supportato');
    }
    switch ($major) {
        case 0: return $value;
        case 1: return -1 - $value;
        case 2:
        case 3:
            if ($value < 0 || $offset + $value > $len) throw new ApiError('CBOR non valido');
            $str = substr($data, $offset, $value);
            $offset += $value;
            return $str;
        case 4:
            if ($value > 1000) throw new ApiError('CBOR non valido');
            $arr = [];
            for ($i = 0; $i < $value; $i++) $arr[] = cbor_decode($data, $offset);
            return $arr;
        case 5:
            if ($value > 1000) throw new ApiError('CBOR non valido');
            $map = [];
            for ($i = 0; $i < $value; $i++) {
                $key = cbor_decode($data, $offset);
                if (!is_int($key) && !is_string($key)) throw new ApiError('CBOR non valido');
                $map[$key] = cbor_decode($data, $offset);
            }
            return $map;
        case 7:
            if ($info === 20) return false;
            if ($info === 21) return true;
            if ($info === 22) return null;
            throw new ApiError('CBOR non supportato');
        default:
            throw new ApiError('CBOR non supportato');
    }
}

function der_len(int $n): string
{
    if ($n < 128) return chr($n);
    $bytes = ltrim(pack('N', $n), "\0");
    return chr(0x80 | strlen($bytes)) . $bytes;
}

function der_tlv(int $tag, string $value): string
{
    return chr($tag) . der_len(strlen($value)) . $value;
}

function der_uint(string $bin): string
{
    $bin = ltrim($bin, "\0");
    if ($bin === '' || (ord($bin[0]) & 0x80)) $bin = "\0" . $bin;
    return der_tlv(0x02, $bin);
}

function pem_from_der(string $der): string
{
    return "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
}

/** Converte una chiave COSE (ES256 o RS256) in PEM SubjectPublicKeyInfo. */
function cose_to_pem(array $key): array
{
    $alg = $key[3] ?? null;
    if ($alg === -7 && ($key[1] ?? null) === 2 && ($key[-1] ?? null) === 1) {
        $x = $key[-2] ?? '';
        $y = $key[-3] ?? '';
        if (!is_string($x) || !is_string($y) || strlen($x) !== 32 || strlen($y) !== 32) throw new ApiError('Chiave pubblica non valida');
        $prefix = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200');
        return [pem_from_der($prefix . "\x04" . $x . $y), -7];
    }
    if ($alg === -257 && ($key[1] ?? null) === 3) {
        $n = $key[-1] ?? '';
        $e = $key[-2] ?? '';
        if (!is_string($n) || !is_string($e) || $n === '' || $e === '') throw new ApiError('Chiave pubblica non valida');
        $rsaKey = der_tlv(0x30, der_uint($n) . der_uint($e));
        $algId = hex2bin('300d06092a864886f70d0101010500');
        $der = der_tlv(0x30, $algId . der_tlv(0x03, "\0" . $rsaKey));
        return [pem_from_der($der), -257];
    }
    throw new ApiError('Algoritmo della passkey non supportato');
}

/* ---------- WebAuthn ---------- */

function rp_id(): string
{
    $host = preg_replace('/:\d+$/', '', $_SERVER['HTTP_HOST'] ?? '');
    if ($host === '' || !preg_match('/^[A-Za-z0-9.-]+$/', $host)) throw new ApiError('Host non valido');
    return strtolower($host);
}

function expected_origin(): string
{
    $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    return ($https ? 'https://' : 'http://') . strtolower($_SERVER['HTTP_HOST'] ?? '');
}

function verify_client_data(string $json, string $type, string $challenge): void
{
    $data = json_decode($json, true);
    if (!is_array($data)) throw new ApiError('clientData non valido');
    if (($data['type'] ?? '') !== $type) throw new ApiError('Tipo operazione non valido');
    if (!hash_equals($challenge, (string) ($data['challenge'] ?? ''))) throw new ApiError('Challenge non valida');
    if (!hash_equals(expected_origin(), (string) ($data['origin'] ?? ''))) throw new ApiError('Origin non valida');
}

/** Valida rpIdHash e flag UP/UV; restituisce [flags, signCount]. */
function verify_auth_data(string $authData): array
{
    if (strlen($authData) < 37) throw new ApiError('authData non valido');
    if (!hash_equals(hash('sha256', rp_id(), true), substr($authData, 0, 32))) throw new ApiError('RP ID non valido');
    $flags = ord($authData[32]);
    if (!($flags & 0x01)) throw new ApiError('Presenza utente mancante');
    if (!($flags & 0x04)) throw new ApiError('Verifica utente mancante');
    $count = unpack('N', substr($authData, 33, 4))[1];
    return [$flags, $count];
}

/** Restituisce ['id' => b64url, 'publicKey' => PEM, 'alg' => int, 'signCount' => int]. */
function verify_registration(array $cred, string $challenge): array
{
    $clientData = b64u_decode((string) ($cred['clientDataJSON'] ?? ''));
    $attestation = b64u_decode((string) ($cred['attestationObject'] ?? ''));
    verify_client_data($clientData, 'webauthn.create', $challenge);

    $att = cbor_decode($attestation);
    if (!is_array($att) || !isset($att['authData']) || !is_string($att['authData'])) throw new ApiError('Attestation non valida');
    $authData = $att['authData'];
    [$flags, $count] = verify_auth_data($authData);
    if (!($flags & 0x40) || strlen($authData) < 55) throw new ApiError('Dati credenziale mancanti');

    $idLen = unpack('n', substr($authData, 53, 2))[1];
    $credId = substr($authData, 55, $idLen);
    if (strlen($credId) !== $idLen || $idLen === 0) throw new ApiError('ID credenziale non valido');
    $offset = 55 + $idLen;
    $coseKey = cbor_decode($authData, $offset);
    if (!is_array($coseKey)) throw new ApiError('Chiave pubblica non valida');
    [$pem, $alg] = cose_to_pem($coseKey);
    if (openssl_pkey_get_public($pem) === false) throw new ApiError('Chiave pubblica non valida');

    return ['id' => b64u_encode($credId), 'publicKey' => $pem, 'alg' => $alg, 'signCount' => $count];
}

/** Verifica una assertion; restituisce il nuovo signCount. */
function verify_assertion(array $cred, array $stored, string $challenge): int
{
    $clientData = b64u_decode((string) ($cred['clientDataJSON'] ?? ''));
    $authData = b64u_decode((string) ($cred['authenticatorData'] ?? ''));
    $signature = b64u_decode((string) ($cred['signature'] ?? ''));
    verify_client_data($clientData, 'webauthn.get', $challenge);
    [, $count] = verify_auth_data($authData);

    $ok = openssl_verify($authData . hash('sha256', $clientData, true), $signature, $stored['publicKey'], OPENSSL_ALGO_SHA256);
    if ($ok !== 1) throw new ApiError('Firma non valida', 401);
    if (($count !== 0 || $stored['signCount'] !== 0) && $count <= $stored['signCount']) {
        throw new ApiError('Contatore passkey non valido', 401);
    }
    return $count;
}
