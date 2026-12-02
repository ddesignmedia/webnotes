<?php
/**
 * WebNotes – Granulares Sync-, Speicher- & Asset-Backend (api.php)
 * Optimiert für Wacom Cintiq 22 (Windows) & iPad (Apple Pencil) mit Offline-Queue & Konfliktschutz.
 */

declare(strict_types=1);
error_reporting(E_ALL);
ini_set('display_errors', '0');

// Session mit langer Lebensdauer starten
$cookieLifetime = 60 * 60 * 24 * 30; // 30 Tage
session_set_cookie_params([
    'lifetime' => $cookieLifetime,
    'path'     => '/',
    'httponly' => true,
    'samesite' => 'Lax'
]);
session_start();

define('DATA_DIR', __DIR__ . '/data');
define('NOTEBOOKS_DIR', DATA_DIR . '/notebooks');
define('AUTH_FILE', DATA_DIR . '/auth.json');
define('FOLDERS_FILE', DATA_DIR . '/folders.json');
define('AUTH_COOKIE_NAME', 'webnotes_auth_token');
define('DEFAULT_PIN', 'schule2026'); // Wird beim ersten Start als bcrypt-Hash in data/auth.json gespeichert

// Basisverzeichnisse und Schutzdateien sicherstellen
function initStorage(): void {
    foreach ([DATA_DIR, NOTEBOOKS_DIR] as $dir) {
        if (!is_dir($dir)) {
            @mkdir($dir, 0755, true);
        }
    }

    $htaccess = DATA_DIR . '/.htaccess';
    if (!file_exists($htaccess)) {
        $rules = "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n    Order deny,allow\n    Deny from all\n</IfModule>\nOptions -Indexes\n";
        @file_put_contents($htaccess, $rules, LOCK_EX);
    }

    if (!file_exists(AUTH_FILE)) {
        $secret = bin2hex(random_bytes(32));
        $authData = [
            'passwordHash' => password_hash(DEFAULT_PIN, PASSWORD_DEFAULT),
            'cookieSecret' => $secret,
            'updatedAt'    => round(microtime(true) * 1000)
        ];
        writeJsonAtomic(AUTH_FILE, $authData);
    }

    if (!file_exists(FOLDERS_FILE)) {
        $now = (int)round(microtime(true) * 1000);
        $defaultFolders = [
            'folders' => [
                [
                    'id'        => 'fld_mint',
                    'name'      => '5 NTB – Natur & Technik',
                    'color'     => '#6ea864',
                    'createdAt' => $now,
                    'order'     => 1
                ],
                [
                    'id'        => 'fld_chemie',
                    'name'      => 'Chemie & Übungen',
                    'color'     => '#2b579a',
                    'createdAt' => $now,
                    'order'     => 2
                ],
                [
                    'id'        => 'fld_allgemein',
                    'name'      => 'Tafelanschriebe',
                    'color'     => '#d97706',
                    'createdAt' => $now,
                    'order'     => 3
                ]
            ],
            'lastModified' => $now
        ];
        writeJsonAtomic(FOLDERS_FILE, $defaultFolders);
    }
}

/**
 * Atomares Schreiben von JSON-Dateien (verhindert korrupte JSONs bei Verbindungsabbruch)
 */
function writeJsonAtomic(string $path, array $data): bool {
    $dir = dirname($path);
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT);
    if ($json === false) {
        return false;
    }
    $tmpFile = $path . '.tmp.' . uniqid('', true);
    if (@file_put_contents($tmpFile, $json, LOCK_EX) === false) {
        return false;
    }
    if (!@rename($tmpFile, $path)) {
        $copied = @copy($tmpFile, $path);
        @unlink($tmpFile);
        return $copied;
    }
    return true;
}

function readJsonFile(string $path, array $default = []): array {
    if (!file_exists($path)) {
        return $default;
    }
    $raw = @file_get_contents($path);
    if ($raw === false || $raw === '') {
        return $default;
    }
    $decoded = json_decode($raw, true);
    return is_array($decoded) ? $decoded : $default;
}

function sendJson(array $payload, int $statusCode = 200): void {
    http_response_code($statusCode);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function getJsonBody(): array {
    $raw = file_get_contents('php://input');
    if (!$raw) {
        return [];
    }
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function sanitizeId(string $id, string $prefix = ''): string {
    $clean = preg_replace('/[^a-zA-Z0-9_\-]/', '', $id) ?? '';
    if ($prefix !== '' && strpos($clean, $prefix) !== 0) {
        $clean = $prefix . $clean;
    }
    return substr($clean, 0, 80);
}

function nowMs(): int {
    return (int)round(microtime(true) * 1000);
}

// Authentifizierung wird bereits durch das übergeordnete /locked Portal gewährleistet
function isAuthenticated(): bool {
    return true;
}

function setAuthSessionAndCookie(): void {
    $_SESSION['webnotes_authed'] = true;
    $authData = readJsonFile(AUTH_FILE);
    $secret = $authData['cookieSecret'] ?? '';
    $token = hash_hmac('sha256', 'webnotes_valid_user', $secret . ($authData['passwordHash'] ?? ''));
    setcookie(AUTH_COOKIE_NAME, $token, [
        'expires'  => time() + (60 * 60 * 24 * 30),
        'path'     => '/',
        'httponly' => true,
        'samesite' => 'Lax'
    ]);
}

function clearAuthSessionAndCookie(): void {
    $_SESSION['webnotes_authed'] = false;
    session_destroy();
    setcookie(AUTH_COOKIE_NAME, '', [
        'expires'  => time() - 3600,
        'path'     => '/',
        'httponly' => true,
        'samesite' => 'Lax'
    ]);
}

function createEmptyPageData(string $pageId, int $timestamp): array {
    return [
        'pageId'       => $pageId,
        'lastModified' => $timestamp,
        'strokes'      => [],
        'shapes'       => [],
        'texts'        => [],
        'images'       => [],
        'stickers'     => [],
        'labItems'     => [],
        'backgroundAsset' => null
    ];
}

function ensureDefaultDemoNotebook(): void {
    // Falls noch überhaupt kein Heft existiert, erstelle ein Starter-Heft ("5 NTB" wie im Referenz-Screenshot)
    $existing = glob(NOTEBOOKS_DIR . '/nb_*', GLOB_ONLYDIR);
    if (!empty($existing)) {
        return;
    }
    $nbId = 'nb_demo_5ntb';
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    @mkdir($nbPath . '/assets', 0755, true);

    $now = nowMs();
    $coverPageId = 'page_cover_1';
    $firstPageId = 'page_sheet_1';

    $meta = [
        'id'           => $nbId,
        'title'        => '5 NTB – Natur und Technik',
        'folderId'     => 'fld_mint',
        'createdAt'    => $now,
        'lastModified' => $now,
        'coverStyle'   => [
            'preset'       => 'sage',       // Salbeigrün mit hellgrünem Buchrücken
            'bgColor'      => '#88b378',
            'spineColor'   => '#a3c995',
            'pattern'      => 'school_label',
            'labelTitle'   => '5 NTB',
            'labelSub'     => 'Tafelheft & Notizen'
        ],
        'pages' => [
            [
                'id'              => $coverPageId,
                'isCover'         => true,
                'paperColor'      => '#88b378',
                'paperTemplate'   => 'cover_sage',
                'backgroundAsset' => null,
                'lastModified'    => $now
            ],
            [
                'id'              => $firstPageId,
                'isCover'         => false,
                'paperColor'      => '#fbf8ee',
                'paperTemplate'   => 'grid_5mm',
                'backgroundAsset' => null,
                'lastModified'    => $now
            ]
        ]
    ];

    writeJsonAtomic($nbPath . '/meta.json', $meta);
    writeJsonAtomic($nbPath . '/page_' . $coverPageId . '.json', createEmptyPageData($coverPageId, $now));
    writeJsonAtomic($nbPath . '/page_' . $firstPageId . '.json', createEmptyPageData($firstPageId, $now));
}

function deleteDirectoryRecursive(string $dir): bool {
    if (!is_dir($dir)) {
        return true;
    }
    $items = scandir($dir);
    if ($items === false) {
        return false;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $path = $dir . '/' . $item;
        if (is_dir($path)) {
            deleteDirectoryRecursive($path);
        } else {
            @unlink($path);
        }
    }
    return @rmdir($dir);
}

/**
 * Entfernt verwaiste Bild-/PDF-Dateien aus dem assets/-Ordner eines Hefts,
 * die von keiner verbleibenden Seite (page_*.json) und nicht in meta.json referenziert werden.
 *
 * @param string $nbPath         Pfad zum Heft-Verzeichnis
 * @param array  $serverMeta     Aktuelle Heft-Metadaten (inkl. verbleibender pages)
 * @param string $deletedBlob    Zusammengefasster Rohtext gerade gelöschter Seiten (für sofortige Bereinigung)
 * @param int    $graceSeconds   Karenzzeit für kürzlich hochgeladene, noch nicht gespeicherte Assets
 */
function cleanupUnusedNotebookAssets(string $nbPath, array $serverMeta, string $deletedBlob = '', int $graceSeconds = 60): int {
    $assetsDir = $nbPath . '/assets';
    if (!is_dir($assetsDir)) {
        return 0;
    }

    $assetFiles = @scandir($assetsDir);
    if ($assetFiles === false) {
        return 0;
    }

    // Alle noch aktiven Referenzen aus meta.json + allen verbleibenden page_<id>.json einsammeln
    $activeChunks = [];
    $metaEncoded = json_encode($serverMeta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (is_string($metaEncoded)) {
        $activeChunks[] = $metaEncoded;
    }

    if (!empty($serverMeta['pages']) && is_array($serverMeta['pages'])) {
        foreach ($serverMeta['pages'] as $p) {
            if (!is_array($p) || empty($p['id'])) {
                continue;
            }
            $pid = sanitizeId((string)$p['id'], 'page_');
            $pFile = $nbPath . '/page_' . $pid . '.json';
            if (is_file($pFile)) {
                $raw = @file_get_contents($pFile);
                if (is_string($raw) && $raw !== '') {
                    $activeChunks[] = $raw;
                }
            }
        }
    }

    $activeBlob = implode("\n", $activeChunks);
    $nowSec = time();
    $removedCount = 0;

    foreach ($assetFiles as $file) {
        if ($file === '.' || $file === '..' || $file === '.htaccess') {
            continue;
        }
        $fullPath = $assetsDir . '/' . $file;
        if (!is_file($fullPath)) {
            continue;
        }

        $encodedFile = rawurlencode($file);
        $isStillReferenced = (strpos($activeBlob, $file) !== false)
            || ($encodedFile !== $file && strpos($activeBlob, $encodedFile) !== false);

        if ($isStillReferenced) {
            continue;
        }

        // Sofort löschen, wenn die Datei nachweislich auf einer gerade gelöschten Seite lag;
        // andere verwaiste Dateien erst nach der Karenzzeit entfernen (Schutz bei parallelem Upload/Autosave).
        $wasOnDeletedPage = ($deletedBlob !== '') && (
            strpos($deletedBlob, $file) !== false
            || ($encodedFile !== $file && strpos($deletedBlob, $encodedFile) !== false)
        );
        $mtime = @filemtime($fullPath);
        $isOlderThanGrace = ($mtime !== false && ($nowSec - $mtime) >= $graceSeconds);

        if ($wasOnDeletedPage || $isOlderThanGrace) {
            if (@unlink($fullPath)) {
                $removedCount++;
            }
        }
    }

    return $removedCount;
}

function copyDirectoryRecursive(string $src, string $dst): bool {
    if (!is_dir($src)) {
        return false;
    }
    @mkdir($dst, 0755, true);
    $items = scandir($src);
    if ($items === false) {
        return false;
    }
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') {
            continue;
        }
        $srcPath = $src . '/' . $item;
        $dstPath = $dst . '/' . $item;
        if (is_dir($srcPath)) {
            copyDirectoryRecursive($srcPath, $dstPath);
        } else {
            @copy($srcPath, $dstPath);
        }
    }
    return true;
}

// Initialisierung ausführen
initStorage();
ensureDefaultDemoNotebook();

$action = $_GET['action'] ?? $_POST['action'] ?? '';
$body = [];
if ($_SERVER['REQUEST_METHOD'] === 'POST' && empty($_POST) && empty($_FILES)) {
    $body = getJsonBody();
    if ($action === '' && isset($body['action'])) {
        $action = (string)$body['action'];
    }
}

// Öffentliche / Auth-Endpunkte
if ($action === 'auth_status' || $action === 'ping') {
    sendJson([
        'ok'            => true,
        'authenticated' => isAuthenticated(),
        'serverTime'    => nowMs()
    ]);
}

if ($action === 'login') {
    $password = (string)($body['password'] ?? $_POST['password'] ?? '');
    $authData = readJsonFile(AUTH_FILE);
    $hash = $authData['passwordHash'] ?? '';

    if ($password !== '' && $hash !== '' && password_verify($password, $hash)) {
        setAuthSessionAndCookie();
        sendJson([
            'ok'            => true,
            'authenticated' => true,
            'serverTime'    => nowMs()
        ]);
    }
    sendJson([
        'ok'    => false,
        'error' => 'Ungültiges Passwort / PIN. (Standard beim Erststart: schule2026)'
    ], 401);
}

if ($action === 'logout') {
    clearAuthSessionAndCookie();
    sendJson(['ok' => true, 'authenticated' => false]);
}

// Alle weiteren Aktionen erfordern gültige Authentifizierung
if (!isAuthenticated()) {
    sendJson([
        'ok'            => false,
        'authenticated' => false,
        'error'         => 'Nicht angemeldet. Bitte zuerst einloggen.'
    ], 401);
}

// Passwort ändern
if ($action === 'change_password') {
    $currentPassword = (string)($body['currentPassword'] ?? '');
    $newPassword = (string)($body['newPassword'] ?? '');
    if (strlen($newPassword) < 4) {
        sendJson(['ok' => false, 'error' => 'Das neue Passwort muss mindestens 4 Zeichen lang sein.'], 400);
    }
    $authData = readJsonFile(AUTH_FILE);
    if (!password_verify($currentPassword, $authData['passwordHash'] ?? '')) {
        sendJson(['ok' => false, 'error' => 'Aktuelles Passwort ist nicht korrekt.'], 403);
    }
    $authData['passwordHash'] = password_hash($newPassword, PASSWORD_DEFAULT);
    $authData['updatedAt'] = nowMs();
    writeJsonAtomic(AUTH_FILE, $authData);
    setAuthSessionAndCookie();
    sendJson(['ok' => true]);
}

// Dashboard-Daten abrufen (Ordner + alle Hefte mit Cover & Seitenanzahl)
if ($action === 'dashboard') {
    $foldersData = readJsonFile(FOLDERS_FILE, ['folders' => []]);
    $notebooks = [];
    $dirs = glob(NOTEBOOKS_DIR . '/nb_*', GLOB_ONLYDIR) ?: [];

    foreach ($dirs as $dir) {
        $metaPath = $dir . '/meta.json';
        if (file_exists($metaPath)) {
            $meta = readJsonFile($metaPath);
            if (!empty($meta['id'])) {
                $notebooks[] = [
                    'id'           => $meta['id'],
                    'title'        => $meta['title'] ?? 'Unbenanntes Heft',
                    'folderId'     => $meta['folderId'] ?? 'fld_mint',
                    'createdAt'    => $meta['createdAt'] ?? 0,
                    'lastModified' => $meta['lastModified'] ?? 0,
                    'coverStyle'   => $meta['coverStyle'] ?? [],
                    'pageCount'    => isset($meta['pages']) && is_array($meta['pages']) ? count($meta['pages']) : 0,
                    'firstPageId'  => $meta['pages'][0]['id'] ?? null
                ];
            }
        }
    }

    // Sortiere Hefte absteigend nach letzter Änderung
    usort($notebooks, fn($a, $b) => ($b['lastModified'] <=> $a['lastModified']));

    sendJson([
        'ok'         => true,
        'folders'    => $foldersData['folders'] ?? [],
        'notebooks'  => $notebooks,
        'serverTime' => nowMs()
    ]);
}

// Ordner speichern (Anlegen, Umbenennen, Farbe ändern, Sortieren, Löschen)
if ($action === 'save_folders') {
    $folders = $body['folders'] ?? null;
    if (!is_array($folders)) {
        sendJson(['ok' => false, 'error' => 'Ungültige Ordner-Liste.'], 400);
    }
    $cleanFolders = [];
    foreach ($folders as $idx => $f) {
        if (!is_array($f) || empty($f['id'])) {
            continue;
        }
        $cleanFolders[] = [
            'id'        => sanitizeId((string)$f['id'], 'fld_'),
            'name'      => trim((string)($f['name'] ?? 'Ordner')),
            'color'     => preg_match('/^#[0-9a-fA-F]{6}$/', (string)($f['color'] ?? '')) ? $f['color'] : '#2b579a',
            'createdAt' => (int)($f['createdAt'] ?? nowMs()),
            'order'     => (int)($f['order'] ?? ($idx + 1))
        ];
    }
    $now = nowMs();
    writeJsonAtomic(FOLDERS_FILE, [
        'folders'      => $cleanFolders,
        'lastModified' => $now
    ]);
    sendJson(['ok' => true, 'folders' => $cleanFolders, 'lastModified' => $now]);
}

// Neues Heft anlegen
if ($action === 'create_notebook') {
    $now = nowMs();
    $nbId = !empty($body['id']) ? sanitizeId((string)$body['id'], 'nb_') : ('nb_' . $now . '_' . substr(bin2hex(random_bytes(3)), 0, 6));
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    @mkdir($nbPath . '/assets', 0755, true);

    $title = trim((string)($body['title'] ?? 'Neues Heft'));
    $folderId = sanitizeId((string)($body['folderId'] ?? 'fld_mint'));
    $paperColor = (string)($body['paperColor'] ?? '#fbf8ee');
    $paperTemplate = (string)($body['paperTemplate'] ?? 'grid_5mm');

    $coverStyle = is_array($body['coverStyle'] ?? null) ? $body['coverStyle'] : [
        'preset'     => 'sage',
        'bgColor'    => '#88b378',
        'spineColor' => '#a3c995',
        'pattern'    => 'school_label',
        'labelTitle' => $title,
        'labelSub'   => date('d.m.Y')
    ];

    $hasCover = $body['hasCover'] ?? true;
    $pages = [];

    if ($hasCover) {
        $coverId = 'page_cov_' . substr(bin2hex(random_bytes(4)), 0, 8);
        $pages[] = [
            'id'              => $coverId,
            'isCover'         => true,
            'paperColor'      => $coverStyle['bgColor'] ?? '#88b378',
            'paperTemplate'   => 'cover_' . ($coverStyle['preset'] ?? 'sage'),
            'backgroundAsset' => null,
            'lastModified'    => $now
        ];
        writeJsonAtomic($nbPath . '/page_' . $coverId . '.json', createEmptyPageData($coverId, $now));
    }

    $page1Id = 'page_' . substr(bin2hex(random_bytes(4)), 0, 8);
    $pages[] = [
        'id'              => $page1Id,
        'isCover'         => false,
        'paperColor'      => $paperColor,
        'paperTemplate'   => $paperTemplate,
        'backgroundAsset' => null,
        'lastModified'    => $now
    ];
    writeJsonAtomic($nbPath . '/page_' . $page1Id . '.json', createEmptyPageData($page1Id, $now));

    $meta = [
        'id'           => $nbId,
        'title'        => $title,
        'folderId'     => $folderId,
        'createdAt'    => $now,
        'lastModified' => $now,
        'coverStyle'   => $coverStyle,
        'pages'        => $pages
    ];

    writeJsonAtomic($nbPath . '/meta.json', $meta);
    sendJson(['ok' => true, 'notebook' => $meta]);
}

// Heft duplizieren
if ($action === 'duplicate_notebook') {
    $srcId = sanitizeId((string)($body['notebookId'] ?? ''), 'nb_');
    $srcPath = NOTEBOOKS_DIR . '/' . $srcId;
    if (!is_dir($srcPath) || !file_exists($srcPath . '/meta.json')) {
        sendJson(['ok' => false, 'error' => 'Quell-Heft nicht gefunden.'], 404);
    }
    $now = nowMs();
    $newId = 'nb_' . $now . '_' . substr(bin2hex(random_bytes(3)), 0, 6);
    $dstPath = NOTEBOOKS_DIR . '/' . $newId;

    if (!copyDirectoryRecursive($srcPath, $dstPath)) {
        sendJson(['ok' => false, 'error' => 'Fehler beim Kopieren des Heftes.'], 500);
    }

    $meta = readJsonFile($dstPath . '/meta.json');
    $meta['id'] = $newId;
    $meta['title'] = ($meta['title'] ?? 'Heft') . ' (Kopie)';
    $meta['createdAt'] = $now;
    $meta['lastModified'] = $now;
    writeJsonAtomic($dstPath . '/meta.json', $meta);

    sendJson(['ok' => true, 'notebook' => $meta]);
}

// Heft löschen
if ($action === 'delete_notebook') {
    $nbId = sanitizeId((string)($body['notebookId'] ?? $_GET['notebookId'] ?? ''), 'nb_');
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    if (!is_dir($nbPath)) {
        sendJson(['ok' => false, 'error' => 'Heft nicht gefunden.'], 404);
    }
    deleteDirectoryRecursive($nbPath);
    sendJson(['ok' => true, 'deletedId' => $nbId]);
}

// Heft-Metadaten abrufen / Polling für Multi-Device-Sync (poll_meta / get_notebook)
if ($action === 'get_notebook' || $action === 'poll_meta') {
    $nbId = sanitizeId((string)($_GET['notebookId'] ?? $body['notebookId'] ?? ''), 'nb_');
    $metaPath = NOTEBOOKS_DIR . '/' . $nbId . '/meta.json';
    if (!file_exists($metaPath)) {
        sendJson(['ok' => false, 'error' => 'Heft nicht gefunden.'], 404);
    }
    $meta = readJsonFile($metaPath);
    sendJson([
        'ok'         => true,
        'meta'       => $meta,
        'serverTime' => nowMs()
    ]);
}

// Heft-Metadaten speichern (Titel, Ordner, Cover-Stil, Seiten-Reihenfolge, Papier-Templates)
if ($action === 'save_meta') {
    $nbId = sanitizeId((string)($body['notebookId'] ?? ''), 'nb_');
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    $metaPath = $nbPath . '/meta.json';
    if (!file_exists($metaPath)) {
        sendJson(['ok' => false, 'error' => 'Heft nicht gefunden.'], 404);
    }

    $serverMeta = readJsonFile($metaPath);
    $baseTimestamp = isset($body['baseTimestamp']) ? (int)$body['baseTimestamp'] : 0;
    $forceOverwrite = !empty($body['force']);

    // Konfliktschutz falls Metadaten auf anderem Gerät neuer sind
    if (!$forceOverwrite && $baseTimestamp > 0 && isset($serverMeta['lastModified']) && (int)$serverMeta['lastModified'] > $baseTimestamp) {
        sendJson([
            'ok'         => false,
            'conflict'   => true,
            'error'      => 'Heft-Struktur wurde zwischenzeitlich auf einem anderen Gerät geändert.',
            'serverMeta' => $serverMeta
        ], 409);
    }

    $now = nowMs();
    if (isset($body['title'])) {
        $serverMeta['title'] = trim((string)$body['title']);
    }
    if (isset($body['folderId'])) {
        $serverMeta['folderId'] = sanitizeId((string)$body['folderId']);
    }
    if (isset($body['coverStyle']) && is_array($body['coverStyle'])) {
        $serverMeta['coverStyle'] = $body['coverStyle'];
    }

    if (isset($body['pages']) && is_array($body['pages'])) {
        $existingPageMap = [];
        foreach (($serverMeta['pages'] ?? []) as $p) {
            $existingPageMap[$p['id']] = $p;
        }

        $newPages = [];
        $keepIds = [];
        foreach ($body['pages'] as $p) {
            if (!is_array($p) || empty($p['id'])) {
                continue;
            }
            $pid = sanitizeId((string)$p['id'], 'page_');
            $keepIds[$pid] = true;
            $prev = $existingPageMap[$pid] ?? null;

            $pageEntry = [
                'id'              => $pid,
                'isCover'         => !empty($p['isCover']),
                'paperColor'      => (string)($p['paperColor'] ?? ($prev['paperColor'] ?? '#fbf8ee')),
                'paperTemplate'   => (string)($p['paperTemplate'] ?? ($prev['paperTemplate'] ?? 'grid_5mm')),
                'backgroundAsset' => $p['backgroundAsset'] ?? ($prev['backgroundAsset'] ?? null),
                'aspectRatio'     => isset($p['aspectRatio']) ? (float)$p['aspectRatio'] : ($prev['aspectRatio'] ?? 0.70707),
                'lastModified'    => isset($p['lastModified']) ? (int)$p['lastModified'] : ($prev['lastModified'] ?? $now)
            ];
            $newPages[] = $pageEntry;

            // Falls Seite neu angelegt wurde, leere Seitendatei erstellen
            $pageFilePath = $nbPath . '/page_' . $pid . '.json';
            if (!file_exists($pageFilePath)) {
                // Falls eine Quellseite zum Duplizieren angegeben wurde
                if (!empty($p['duplicateFrom'])) {
                    $srcPid = sanitizeId((string)$p['duplicateFrom'], 'page_');
                    $srcPagePath = $nbPath . '/page_' . $srcPid . '.json';
                    if (file_exists($srcPagePath)) {
                        $copiedData = readJsonFile($srcPagePath);
                        $copiedData['pageId'] = $pid;
                        $copiedData['lastModified'] = $now;
                        writeJsonAtomic($pageFilePath, $copiedData);
                    } else {
                        writeJsonAtomic($pageFilePath, createEmptyPageData($pid, $now));
                    }
                } else {
                    writeJsonAtomic($pageFilePath, createEmptyPageData($pid, $now));
                }
            }
        }

        // Gelöschte Seiten-JSONs aufräumen (und vorher Referenzen für sofortiges Asset-Cleanup merken)
        $deletedChunks = [];
        $deletedAnyPage = false;
        foreach ($existingPageMap as $oldPid => $oldPageMeta) {
            if (!isset($keepIds[$oldPid])) {
                $deletedAnyPage = true;
                $oldMetaEnc = json_encode($oldPageMeta, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
                if (is_string($oldMetaEnc)) {
                    $deletedChunks[] = $oldMetaEnc;
                }
                $oldFile = $nbPath . '/page_' . $oldPid . '.json';
                if (file_exists($oldFile)) {
                    $oldRaw = @file_get_contents($oldFile);
                    if (is_string($oldRaw) && $oldRaw !== '') {
                        $deletedChunks[] = $oldRaw;
                    }
                    @unlink($oldFile);
                }
            }
        }

        $serverMeta['pages'] = $newPages;

        if ($deletedAnyPage) {
            cleanupUnusedNotebookAssets($nbPath, $serverMeta, implode("\n", $deletedChunks));
        }
    }

    $serverMeta['lastModified'] = $now;
    writeJsonAtomic($metaPath, $serverMeta);

    sendJson([
        'ok'           => true,
        'meta'         => $serverMeta,
        'lastModified' => $now
    ]);
}

// Einzelne Seite abrufen (oder mehrere Seiten auf einmal via pageIds)
if ($action === 'get_page') {
    $nbId = sanitizeId((string)($_GET['notebookId'] ?? $body['notebookId'] ?? ''), 'nb_');
    $pageId = sanitizeId((string)($_GET['pageId'] ?? $body['pageId'] ?? ''), 'page_');
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    if (!is_dir($nbPath)) {
        sendJson(['ok' => false, 'error' => 'Heft nicht gefunden.'], 404);
    }

    $pageFile = $nbPath . '/page_' . $pageId . '.json';
    if (!file_exists($pageFile)) {
        $now = nowMs();
        $empty = createEmptyPageData($pageId, $now);
        writeJsonAtomic($pageFile, $empty);
        sendJson(['ok' => true, 'page' => $empty]);
    }

    $pageData = readJsonFile($pageFile);
    sendJson(['ok' => true, 'page' => $pageData]);
}

// Alle Seiten eines Heftes auf einmal laden (z. B. für 300-DPI PDF-Export oder Thumbnail-Warmup)
if ($action === 'get_all_pages') {
    $nbId = sanitizeId((string)($_GET['notebookId'] ?? $body['notebookId'] ?? ''), 'nb_');
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    $metaPath = $nbPath . '/meta.json';
    if (!file_exists($metaPath)) {
        sendJson(['ok' => false, 'error' => 'Heft nicht gefunden.'], 404);
    }
    $meta = readJsonFile($metaPath);
    $pagesData = [];
    foreach (($meta['pages'] ?? []) as $p) {
        $pid = $p['id'];
        $pFile = $nbPath . '/page_' . $pid . '.json';
        $pagesData[$pid] = file_exists($pFile) ? readJsonFile($pFile) : createEmptyPageData($pid, (int)($p['lastModified'] ?? 0));
    }
    sendJson([
        'ok'    => true,
        'meta'  => $meta,
        'pages' => $pagesData
    ]);
}

// Einzelne Seite speichern (Granularer Auto-Save + 409 Stale-Tab-Konfliktschutz)
if ($action === 'save_page') {
    $nbId = sanitizeId((string)($body['notebookId'] ?? ''), 'nb_');
    $pageId = sanitizeId((string)($body['pageId'] ?? ''), 'page_');
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    $metaPath = $nbPath . '/meta.json';

    if (!file_exists($metaPath) || $pageId === '') {
        sendJson(['ok' => false, 'error' => 'Heft oder Seite ungültig.'], 404);
    }

    $pageFile = $nbPath . '/page_' . $pageId . '.json';
    $serverPage = file_exists($pageFile) ? readJsonFile($pageFile) : null;

    $baseTimestamp = isset($body['baseTimestamp']) ? (int)$body['baseTimestamp'] : 0;
    $forceOverwrite = !empty($body['force']);

    // Konfliktschutz: Ist der Stand auf dem Server neuer als der baseTimestamp des Clients?
    if (!$forceOverwrite && $serverPage !== null && $baseTimestamp > 0) {
        $serverTs = (int)($serverPage['lastModified'] ?? 0);
        if ($serverTs > $baseTimestamp) {
            sendJson([
                'ok'              => false,
                'conflict'        => true,
                'error'           => 'Diese Seite wurde auf einem anderen Gerät aktualisiert.',
                'serverPage'      => $serverPage,
                'serverTimestamp' => $serverTs
            ], 409);
        }
    }

    $now = nowMs();
    $incomingData = is_array($body['pageData'] ?? null) ? $body['pageData'] : $body;

    $pagePayload = [
        'pageId'          => $pageId,
        'lastModified'    => $now,
        'strokes'         => is_array($incomingData['strokes'] ?? null) ? $incomingData['strokes'] : [],
        'shapes'          => is_array($incomingData['shapes'] ?? null) ? $incomingData['shapes'] : [],
        'texts'           => is_array($incomingData['texts'] ?? null) ? $incomingData['texts'] : [],
        'images'          => is_array($incomingData['images'] ?? null) ? $incomingData['images'] : [],
        'stickers'        => is_array($incomingData['stickers'] ?? null) ? $incomingData['stickers'] : [],
        'labItems'        => is_array($incomingData['labItems'] ?? null) ? $incomingData['labItems'] : [],
        'backgroundAsset' => $incomingData['backgroundAsset'] ?? ($serverPage['backgroundAsset'] ?? null)
    ];

    if (!writeJsonAtomic($pageFile, $pagePayload)) {
        sendJson(['ok' => false, 'error' => 'Schreibfehler beim Speichern der Seite.'], 500);
    }

    // Aktualisiere lastModified in der meta.json für diese Seite & das Heft
    $meta = readJsonFile($metaPath);
    $pageFound = false;
    if (isset($meta['pages']) && is_array($meta['pages'])) {
        foreach ($meta['pages'] as &$p) {
            if (($p['id'] ?? '') === $pageId) {
                $p['lastModified'] = $now;
                if (isset($incomingData['paperColor'])) {
                    $p['paperColor'] = (string)$incomingData['paperColor'];
                }
                if (isset($incomingData['paperTemplate'])) {
                    $p['paperTemplate'] = (string)$incomingData['paperTemplate'];
                }
                if (array_key_exists('backgroundAsset', $incomingData)) {
                    $p['backgroundAsset'] = $incomingData['backgroundAsset'];
                }
                $pageFound = true;
                break;
            }
        }
        unset($p);
    }
    if (!$pageFound) {
        $meta['pages'][] = [
            'id'              => $pageId,
            'isCover'         => false,
            'paperColor'      => (string)($incomingData['paperColor'] ?? '#fbf8ee'),
            'paperTemplate'   => (string)($incomingData['paperTemplate'] ?? 'grid_5mm'),
            'backgroundAsset' => $incomingData['backgroundAsset'] ?? null,
            'lastModified'    => $now
        ];
    }
    $meta['lastModified'] = $now;
    writeJsonAtomic($metaPath, $meta);

    sendJson([
        'ok'           => true,
        'pageId'       => $pageId,
        'lastModified' => $now,
        'notebookTs'   => $now
    ]);
}

// Asset-Upload (Bilder via Datei-Dialog, Drag & Drop, Ctrl+V Snipping Tool oder gerenderte PDF-Hintergründe)
if ($action === 'upload_asset') {
    $nbId = sanitizeId((string)($_POST['notebookId'] ?? $_GET['notebookId'] ?? $body['notebookId'] ?? ''), 'nb_');
    $nbPath = NOTEBOOKS_DIR . '/' . $nbId;
    if (!is_dir($nbPath)) {
        sendJson(['ok' => false, 'error' => 'Ziel-Heft existiert nicht.'], 404);
    }

    $assetsDir = $nbPath . '/assets';
    if (!is_dir($assetsDir)) {
        @mkdir($assetsDir, 0755, true);
    }

    $allowedMimeToExt = [
        'image/png'  => 'png',
        'image/jpeg' => 'jpg',
        'image/webp' => 'webp',
        'image/gif'  => 'gif',
        'image/svg+xml' => 'svg'
    ];

    // Fall A: Klassischer FormData Multipart-Datei-Upload ($_FILES['file'])
    if (!empty($_FILES['file']) && $_FILES['file']['error'] === UPLOAD_ERR_OK) {
        $tmpName = $_FILES['file']['tmp_name'];
        $finfo = finfo_open(FILEINFO_MIME_TYPE);
        $mime = finfo_file($finfo, $tmpName) ?: '';
        finfo_close($finfo);

        if (!isset($allowedMimeToExt[$mime])) {
            sendJson(['ok' => false, 'error' => 'Nicht unterstütztes Bildformat: ' . $mime], 400);
        }

        $ext = $allowedMimeToExt[$mime];
        $prefix = !empty($_POST['assetType']) ? preg_replace('/[^a-z0-9_]/i', '', (string)$_POST['assetType']) . '_' : 'img_';
        $fileName = $prefix . nowMs() . '_' . substr(bin2hex(random_bytes(4)), 0, 8) . '.' . $ext;
        $destPath = $assetsDir . '/' . $fileName;

        if (!move_uploaded_file($tmpName, $destPath)) {
            sendJson(['ok' => false, 'error' => 'Asset konnte nicht gespeichert werden.'], 500);
        }

        $dims = @getimagesize($destPath);
        sendJson([
            'ok'       => true,
            'fileName' => $fileName,
            'url'      => 'api.php?action=get_asset&notebookId=' . rawurlencode($nbId) . '&file=' . rawurlencode($fileName),
            'width'    => $dims ? (int)$dims[0] : 0,
            'height'   => $dims ? (int)$dims[1] : 0
        ]);
    }

    // Fall B: Data-URL Fallback (falls vom Client als Base64 übergeben)
    $dataUrl = (string)($body['dataUrl'] ?? $_POST['dataUrl'] ?? '');
    if ($dataUrl !== '' && preg_match('/^data:(image\/[a-zA-Z0-9+.\-]+);base64,(.+)$/', $dataUrl, $matches)) {
        $mime = strtolower($matches[1]);
        if (!isset($allowedMimeToExt[$mime])) {
            sendJson(['ok' => false, 'error' => 'Nicht unterstütztes Bildformat.'], 400);
        }
        $binary = base64_decode($matches[2], true);
        if ($binary === false) {
            sendJson(['ok' => false, 'error' => 'Fehlerhafte Base64-Bilddaten.'], 400);
        }
        $ext = $allowedMimeToExt[$mime];
        $prefix = !empty($body['assetType']) ? preg_replace('/[^a-z0-9_]/i', '', (string)$body['assetType']) . '_' : 'img_';
        $fileName = $prefix . nowMs() . '_' . substr(bin2hex(random_bytes(4)), 0, 8) . '.' . $ext;
        $destPath = $assetsDir . '/' . $fileName;

        if (file_put_contents($destPath, $binary, LOCK_EX) === false) {
            sendJson(['ok' => false, 'error' => 'Asset konnte nicht geschrieben werden.'], 500);
        }
        $dims = @getimagesize($destPath);
        sendJson([
            'ok'       => true,
            'fileName' => $fileName,
            'url'      => 'api.php?action=get_asset&notebookId=' . rawurlencode($nbId) . '&file=' . rawurlencode($fileName),
            'width'    => $dims ? (int)$dims[0] : 0,
            'height'   => $dims ? (int)$dims[1] : 0
        ]);
    }

    sendJson(['ok' => false, 'error' => 'Keine gültige Bilddatei empfangen.'], 400);
}

// Authentifizierte Auslieferung von Server-Assets (da ./data/ per .htaccess gesperrt ist)
if ($action === 'get_asset') {
    $nbId = sanitizeId((string)($_GET['notebookId'] ?? ''), 'nb_');
    $file = basename((string)($_GET['file'] ?? ''));
    $filePath = NOTEBOOKS_DIR . '/' . $nbId . '/assets/' . $file;

    if ($file === '' || !file_exists($filePath) || !is_file($filePath)) {
        http_response_code(404);
        exit('Asset not found');
    }

    $ext = strtolower(pathinfo($filePath, PATHINFO_EXTENSION));
    $mimeMap = [
        'png'  => 'image/png',
        'jpg'  => 'image/jpeg',
        'jpeg' => 'image/jpeg',
        'webp' => 'image/webp',
        'gif'  => 'image/gif',
        'svg'  => 'image/svg+xml'
    ];
    $mime = $mimeMap[$ext] ?? 'application/octet-stream';
    $etag = '"' . md5_file($filePath) . '"';

    if (isset($_SERVER['HTTP_IF_NONE_MATCH']) && trim($_SERVER['HTTP_IF_NONE_MATCH']) === $etag) {
        http_response_code(304);
        exit;
    }

    header('Content-Type: ' . $mime);
    header('Content-Length: ' . filesize($filePath));
    header('Cache-Control: private, max-age=31536000, immutable');
    header('ETag: ' . $etag);
    readfile($filePath);
    exit;
}

// =========================================================================
// KOMPLETT-BACKUP (ZIP-EXPORT ALLER ORDNER, HEFTE, SEITEN & ASSETS)
// =========================================================================
function rrmdirRecursive(string $dir): void {
    if (!is_dir($dir)) return;
    $items = @scandir($dir);
    if (!is_array($items)) return;
    foreach ($items as $item) {
        if ($item === '.' || $item === '..') continue;
        $path = $dir . '/' . $item;
        if (is_dir($path)) {
            rrmdirRecursive($path);
        } else {
            @unlink($path);
        }
    }
    @rmdir($dir);
}

if ($action === 'export_backup') {
    if (!class_exists('ZipArchive')) {
        sendJson(['ok' => false, 'error' => 'PHP ZipArchive-Erweiterung ist auf diesem Server nicht aktiviert.'], 500);
    }

    $tmpDir = DATA_DIR . '/_backup_tmp';
    if (!is_dir($tmpDir)) {
        @mkdir($tmpDir, 0755, true);
    }
    $zipPath = $tmpDir . '/backup_' . date('Ymd_His') . '_' . bin2hex(random_bytes(4)) . '.zip';

    $zip = new ZipArchive();
    if ($zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
        sendJson(['ok' => false, 'error' => 'Temporäre Backup-ZIP-Datei konnte nicht erstellt werden.'], 500);
    }

    $folderData = readJsonFile(FOLDERS_FILE, ['folders' => []]);
    $folderCount = is_array($folderData['folders'] ?? null) ? count($folderData['folders']) : 0;
    if (file_exists(FOLDERS_FILE)) {
        $zip->addFile(FOLDERS_FILE, 'folders.json');
    }

    $notebookCount = 0;
    $fileCount = 0;
    if (is_dir(NOTEBOOKS_DIR)) {
        $nbDirs = @scandir(NOTEBOOKS_DIR);
        if (is_array($nbDirs)) {
            foreach ($nbDirs as $nbName) {
                if ($nbName === '.' || $nbName === '..') continue;
                $nbFull = NOTEBOOKS_DIR . '/' . $nbName;
                if (!is_dir($nbFull)) continue;
                $notebookCount++;

                $it = new RecursiveIteratorIterator(
                    new RecursiveDirectoryIterator($nbFull, FilesystemIterator::SKIP_DOTS),
                    RecursiveIteratorIterator::LEAVES_ONLY
                );
                foreach ($it as $fileInfo) {
                    if (!$fileInfo->isFile()) continue;
                    $absPath = $fileInfo->getPathname();
                    $baseName = $fileInfo->getFilename();
                    // Temporäre atomare Schreibdateien überspringen
                    if (strpos($baseName, '.tmp.') !== false) continue;

                    $relInsideData = str_replace('\\', '/', substr($absPath, strlen(DATA_DIR) + 1));
                    $zip->addFile($absPath, $relInsideData);
                    $fileCount++;
                }
            }
        }
    }

    $manifest = [
        'format'        => 'mintboard-backup-v1',
        'exportedAt'    => date('c'),
        'folderCount'   => $folderCount,
        'notebookCount' => $notebookCount,
        'fileCount'     => $fileCount
    ];
    $zip->addFromString('backup-manifest.json', json_encode($manifest, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
    $zip->close();

    if (!file_exists($zipPath)) {
        sendJson(['ok' => false, 'error' => 'Backup-ZIP konnte nicht finalisiert werden.'], 500);
    }

    $downloadName = 'mintboard-backup-' . date('Y-m-d_H-i') . '.zip';
    header('Content-Type: application/zip');
    header('Content-Disposition: attachment; filename="' . $downloadName . '"');
    header('Content-Length: ' . filesize($zipPath));
    header('Cache-Control: no-store, no-cache, must-revalidate');
    readfile($zipPath);
    @unlink($zipPath);
    exit;
}

// =========================================================================
// CHUNKED BACKUP-UPLOAD & WIEDERHERSTELLUNG (.zip ODER DEMO-.json)
// =========================================================================
if ($action === 'import_backup_chunk') {
    $uploadId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($_POST['uploadId'] ?? ''));
    $chunkIndex = (int)($_POST['chunkIndex'] ?? -1);
    $totalChunks = (int)($_POST['totalChunks'] ?? 0);

    if ($uploadId === '' || strlen($uploadId) < 6 || $chunkIndex < 0 || $totalChunks < 1 || $chunkIndex >= $totalChunks) {
        sendJson(['ok' => false, 'error' => 'Ungültige Upload-Chunk-Parameter.'], 400);
    }
    if (!isset($_FILES['chunk']) || $_FILES['chunk']['error'] !== UPLOAD_ERR_OK) {
        sendJson(['ok' => false, 'error' => 'Backup-Chunk konnte nicht empfangen werden.'], 400);
    }

    $uploadDir = DATA_DIR . '/_backup_uploads';
    if (!is_dir($uploadDir)) {
        @mkdir($uploadDir, 0755, true);
    }

    // Veraltete abgebrochene Uploads (> 2 Stunden) aufräumen
    foreach (glob($uploadDir . '/*.part') ?: [] as $oldPart) {
        if (filemtime($oldPart) < time() - 7200) {
            @unlink($oldPart);
        }
    }

    $partPath = $uploadDir . '/' . $uploadId . '.part';
    $chunkData = @file_get_contents($_FILES['chunk']['tmp_name']);
    if ($chunkData === false) {
        sendJson(['ok' => false, 'error' => 'Chunk-Daten konnten nicht gelesen werden.'], 500);
    }

    $flags = ($chunkIndex === 0) ? LOCK_EX : (FILE_APPEND | LOCK_EX);
    if (@file_put_contents($partPath, $chunkData, $flags) === false) {
        sendJson(['ok' => false, 'error' => 'Chunk konnte nicht zwischengespeichert werden.'], 500);
    }

    sendJson(['ok' => true, 'chunkIndex' => $chunkIndex, 'receivedBytes' => strlen($chunkData)]);
}

if ($action === 'import_backup_finalize') {
    $body = getJsonBody();
    $uploadId = preg_replace('/[^a-zA-Z0-9_-]/', '', (string)($body['uploadId'] ?? ''));
    $mode = (($body['mode'] ?? 'merge') === 'replace') ? 'replace' : 'merge';
    $fileType = (($body['fileType'] ?? 'zip') === 'json') ? 'json' : 'zip';

    if ($uploadId === '' || strlen($uploadId) < 6) {
        sendJson(['ok' => false, 'error' => 'Ungültige Upload-ID.'], 400);
    }

    $partPath = DATA_DIR . '/_backup_uploads/' . $uploadId . '.part';
    if (!file_exists($partPath) || !is_file($partPath)) {
        sendJson(['ok' => false, 'error' => 'Hochgeladene Backup-Datei nicht gefunden.'], 404);
    }

    $restoredFolders = 0;
    $restoredNotebooks = 0;
    $restoredFiles = 0;

    // FALL A: Demo-JSON Backup (aus GitHub Pages Demo) direkt auf den PHP-Server importieren
    if ($fileType === 'json') {
        $rawJson = @file_get_contents($partPath);
        @unlink($partPath);
        $decoded = is_string($rawJson) ? json_decode($rawJson, true) : null;
        if (!is_array($decoded) || !isset($decoded['folders']) || !isset($decoded['notebooks']) || !is_array($decoded['folders']) || !is_array($decoded['notebooks'])) {
            sendJson(['ok' => false, 'error' => 'Ungültiges Mint-Board JSON-Backup.'], 400);
        }

        // Ordner übernehmen
        if ($mode === 'replace') {
            $nextFolders = ['folders' => array_values($decoded['folders']), 'lastModified' => nowMs()];
            $restoredFolders = count($nextFolders['folders']);
            writeJsonAtomic(FOLDERS_FILE, $nextFolders);
            rrmdirRecursive(NOTEBOOKS_DIR);
            @mkdir(NOTEBOOKS_DIR, 0755, true);
        } else {
            $existingFolders = readJsonFile(FOLDERS_FILE, ['folders' => []]);
            $byId = [];
            foreach ($existingFolders['folders'] ?? [] as $f) {
                if (isset($f['id'])) $byId[$f['id']] = $f;
            }
            foreach ($decoded['folders'] as $f) {
                if (!is_array($f) || empty($f['id'])) continue;
                if (!isset($byId[$f['id']])) {
                    $byId[$f['id']] = $f;
                    $restoredFolders++;
                }
            }
            writeJsonAtomic(FOLDERS_FILE, ['folders' => array_values($byId), 'lastModified' => nowMs()]);
        }

        // Hefte & Seiten übernehmen
        foreach ($decoded['notebooks'] as $nbKey => $nbEntry) {
            if (!is_array($nbEntry) || !isset($nbEntry['meta']) || !is_array($nbEntry['meta'])) continue;
            $nbId = sanitizeId((string)($nbEntry['meta']['id'] ?? $nbKey), 'nb_');
            $nbDir = NOTEBOOKS_DIR . '/' . $nbId;
            $pagesDir = $nbDir . '/pages';
            $assetsDir = $nbDir . '/assets';
            @mkdir($pagesDir, 0755, true);
            @mkdir($assetsDir, 0755, true);

            $meta = $nbEntry['meta'];
            $meta['id'] = $nbId;
            writeJsonAtomic($nbDir . '/meta.json', $meta);
            $restoredFiles++;

            if (isset($nbEntry['pages']) && is_array($nbEntry['pages'])) {
                foreach ($nbEntry['pages'] as $pageKey => $pageData) {
                    if (!is_array($pageData)) continue;
                    $pageId = sanitizeId((string)($pageData['id'] ?? $pageKey), 'page_');
                    $pageData['id'] = $pageId;
                    writeJsonAtomic($pagesDir . '/' . $pageId . '.json', $pageData);
                    $restoredFiles++;
                }
            }
            $restoredNotebooks++;
        }

        sendJson([
            'ok'                => true,
            'mode'              => $mode,
            'restoredFolders'   => $restoredFolders,
            'restoredNotebooks' => $restoredNotebooks,
            'restoredFiles'     => $restoredFiles
        ]);
    }

    // FALL B: Vollständiges Server-ZIP-Backup
    if (!class_exists('ZipArchive')) {
        @unlink($partPath);
        sendJson(['ok' => false, 'error' => 'PHP ZipArchive-Erweiterung ist auf diesem Server nicht aktiviert.'], 500);
    }

    $zip = new ZipArchive();
    if ($zip->open($partPath) !== true) {
        @unlink($partPath);
        sendJson(['ok' => false, 'error' => 'Die hochgeladene Datei ist kein gültiges ZIP-Archiv.'], 400);
    }

    $allowedAssetExts = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg'];
    $validEntries = [];
    $hasFoldersJson = false;
    $seenNotebooks = [];

    // 1. Strenge Sicherheits- & Strukturprüfung aller ZIP-Einträge (Zip-Slip & Extension-Whitelist)
    for ($i = 0; $i < $zip->numFiles; $i++) {
        $name = str_replace('\\', '/', (string)$zip->getNameIndex($i));
        if ($name === '' || substr($name, -1) === '/') continue;
        if (strpos($name, '..') !== false || $name[0] === '/' || strpos($name, "\0") !== false) {
            $zip->close();
            @unlink($partPath);
            sendJson(['ok' => false, 'error' => 'Unsicherer Dateipfad im Backup-Archiv erkannt.'], 400);
        }

        if ($name === 'backup-manifest.json') {
            continue;
        }
        if ($name === 'folders.json') {
            $hasFoldersJson = true;
            continue;
        }
        if (preg_match('#^notebooks/([a-zA-Z0-9_\-]+)/meta\.json$#', $name, $m)) {
            $validEntries[] = $name;
            $seenNotebooks[$m[1]] = true;
            continue;
        }
        if (preg_match('#^notebooks/([a-zA-Z0-9_\-]+)/pages/([a-zA-Z0-9_\-]+)\.json$#', $name, $m)) {
            $validEntries[] = $name;
            $seenNotebooks[$m[1]] = true;
            continue;
        }
        if (preg_match('#^notebooks/([a-zA-Z0-9_\-]+)/assets/([a-zA-Z0-9_\-\.]+)$#', $name, $m)) {
            $ext = strtolower(pathinfo($m[2], PATHINFO_EXTENSION));
            if (in_array($ext, $allowedAssetExts, true)) {
                $validEntries[] = $name;
                $seenNotebooks[$m[1]] = true;
            }
            continue;
        }
    }

    if (!$hasFoldersJson && count($validEntries) === 0) {
        $zip->close();
        @unlink($partPath);
        sendJson(['ok' => false, 'error' => 'Das ZIP-Archiv enthält keine gültigen Mint-Board-Backup-Daten.'], 400);
    }

    // 2. Bei Voll-Restore: Rollback-Sicherung anlegen
    $rollbackDir = null;
    if ($mode === 'replace' && is_dir(NOTEBOOKS_DIR)) {
        $rollbackDir = DATA_DIR . '/_restore_rollback_' . uniqid('', true);
        if (!@rename(NOTEBOOKS_DIR, $rollbackDir)) {
            $zip->close();
            @unlink($partPath);
            sendJson(['ok' => false, 'error' => 'Bestehende Hefte konnten vor dem Ersetzen nicht gesichert werden.'], 500);
        }
        @mkdir(NOTEBOOKS_DIR, 0755, true);
    }

    try {
        // Ordner wiederherstellen / zusammenführen
        if ($hasFoldersJson) {
            $rawFolders = $zip->getFromName('folders.json');
            $parsedFolders = is_string($rawFolders) ? json_decode($rawFolders, true) : null;
            if (is_array($parsedFolders) && isset($parsedFolders['folders']) && is_array($parsedFolders['folders'])) {
                if ($mode === 'replace') {
                    writeJsonAtomic(FOLDERS_FILE, [
                        'folders'      => array_values($parsedFolders['folders']),
                        'lastModified' => nowMs()
                    ]);
                    $restoredFolders = count($parsedFolders['folders']);
                } else {
                    $existingFolders = readJsonFile(FOLDERS_FILE, ['folders' => []]);
                    $byId = [];
                    foreach ($existingFolders['folders'] ?? [] as $f) {
                        if (isset($f['id'])) $byId[$f['id']] = $f;
                    }
                    foreach ($parsedFolders['folders'] as $f) {
                        if (!is_array($f) || empty($f['id'])) continue;
                        if (!isset($byId[$f['id']])) {
                            $byId[$f['id']] = $f;
                            $restoredFolders++;
                        }
                    }
                    writeJsonAtomic(FOLDERS_FILE, [
                        'folders'      => array_values($byId),
                        'lastModified' => nowMs()
                    ]);
                }
            }
        }

        // Validierte Notebook-Dateien extrahieren
        foreach ($validEntries as $relPath) {
            $content = $zip->getFromName($relPath);
            if ($content === false) continue;
            $destPath = DATA_DIR . '/' . $relPath;
            $destDir = dirname($destPath);
            if (!is_dir($destDir)) {
                @mkdir($destDir, 0755, true);
            }
            if (@file_put_contents($destPath, $content, LOCK_EX) === false) {
                throw new RuntimeException('Datei konnte nicht geschrieben werden: ' . $relPath);
            }
            $restoredFiles++;
        }

        $restoredNotebooks = count($seenNotebooks);
        $zip->close();
        @unlink($partPath);
        if ($rollbackDir && is_dir($rollbackDir)) {
            rrmdirRecursive($rollbackDir);
        }

        sendJson([
            'ok'                => true,
            'mode'              => $mode,
            'restoredFolders'   => $restoredFolders,
            'restoredNotebooks' => $restoredNotebooks,
            'restoredFiles'     => $restoredFiles
        ]);
    } catch (Throwable $err) {
        $zip->close();
        @unlink($partPath);
        if ($rollbackDir && is_dir($rollbackDir)) {
            rrmdirRecursive(NOTEBOOKS_DIR);
            @rename($rollbackDir, NOTEBOOKS_DIR);
        }
        sendJson(['ok' => false, 'error' => 'Wiederherstellung abgebrochen (Rollback ausgeführt): ' . $err->getMessage()], 500);
    }
}

sendJson([
    'ok'    => false,
    'error' => 'Unbekannte API-Action: ' . htmlspecialchars($action)
], 400);
