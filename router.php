<?php
declare(strict_types=1);

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$target = is_string($path) ? realpath(__DIR__ . rawurldecode($path)) : false;
$data = realpath(__DIR__ . '/api/data');
if ($data && $target && ($target === $data || str_starts_with($target, $data . DIRECTORY_SEPARATOR))) {
    http_response_code(404);
    exit;
}
return false;
