/*
 * filesPurge.js
 *
 * Storage → Free up space: the files of file transfers on this device, per
 * contact, type and age, and removing them to free disk space. The messages
 * stay; a file the server still has is downloaded again with a tap.
 *
 * application/sylk-files-purge carries the criteria of a purge to the other
 * devices of the account (sent as application/sylk-api-files-purge from the
 * account to itself; the server journals it and relays it to every device).
 * Each device removes the matching files from its own disk.
 *
 * Spec: docs/messages/sylk-files-purge.md
 *
 * Pure: no RN imports, no SQL, no file system. app.js scans the folders,
 * runs the queries and removes the files.
 */

'use strict';

const CONTENT_TYPE = 'application/sylk-files-purge';
const API_CONTENT_TYPE = 'application/sylk-api-files-purge';
const VERSION = 1;

const KINDS = ['image', 'video', 'audio', 'other'];
const KIND_LABELS = {image: 'Photos', video: 'Videos', audio: 'Audio', other: 'Other files'};

// Age presets of the modal: older than so many days (null: any age).
const AGES = [
    {days: null, label: 'Any age'},
    {days: 7, label: '1 week'},
    {days: 30, label: '1 month'},
    {days: 90, label: '3 months'},
    {days: 180, label: '6 months'},
    {days: 365, label: '1 year'},
];

const DAY_MS = 24 * 3600 * 1000;

const EXTENSIONS = {
    image: ['jpg', 'jpeg', 'png', 'gif', 'heic', 'heif', 'webp', 'tiff', 'bmp'],
    video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', '3gp'],
    audio: ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'opus', 'caf', 'flac'],
};

function fileKind(category, filetype, filename) {
    if (KINDS.indexOf(category) > -1) return category;
    const type = String(filetype || '').toLowerCase();
    for (const kind of ['image', 'video', 'audio']) {
        if (type.startsWith(kind + '/')) return kind;
    }
    let name = String(filename || '').toLowerCase();
    if (name.endsWith('.asc')) name = name.slice(0, -4);
    const dot = name.lastIndexOf('.');
    const ext = dot > -1 ? name.slice(dot + 1) : '';
    for (const kind of Object.keys(EXTENSIONS)) {
        if (EXTENSIONS[kind].indexOf(ext) > -1) return kind;
    }
    return 'other';
}

function _meta(row) {
    if (!row || !row.metadata) return {};
    try {
        const m = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
        return m && typeof m === 'object' ? m : {};
    } catch (e) {
        return {};
    }
}

function _timeMs(row) {
    const u = Number(row && row.unix_timestamp);
    if (u > 0) return u * 1000;
    let t = row && row.timestamp;
    if (t == null || t === '') return null;
    if (typeof t === 'string' && t.charAt(0) === '"') {
        try { t = JSON.parse(t); } catch (e) {}
    }
    const ms = new Date(t).getTime();
    return Number.isFinite(ms) ? ms : null;
}

// The server still has the file: a URL, not past `until`, not a failure.
function _onServer(meta, nowMs) {
    if (!meta.url) return false;
    if (meta.until) {
        const until = new Date(meta.until).getTime();
        if (Number.isFinite(until) && until < nowMs) return false;
    }
    if (meta.error && meta.error !== 'decryption failed') return false;
    return true;
}

function _largest(files) {
    let best = null;
    for (const f of files) {
        const asc = f.name.endsWith('.asc');
        if (!best || (best.asc && !asc) || (best.asc === asc && f.size > best.size)) {
            best = {name: f.name, size: f.size, asc};
        }
    }
    return best ? best.name : '';
}

/*
 * Rows of the modal, one per transfer folder that holds files.
 *
 *   sqlRows: file transfer messages of the account, not deleted
 *            {msg_id, category, metadata, from_uri, to_uri, direction, unix_timestamp, timestamp}
 *   folders: [{peer, id, path, mtimeMs, files: [{name, size}]}] — <account>/<peer>/<id>/
 *
 * A row: {id, msgId, contact, type, size, timeMs, onServer, leftover, folder, files, filename}.
 * Only folders a file transfer message points to: the account folder also holds
 * the journal, addressbook and message backups and the per-contact calls/
 * traces, none of which may ever be taken for a transfer. (`leftover` is kept
 * in the row shape for Blink compatibility and is always false here.)
 */
function buildRows(sqlRows, folders, nowMs = Date.now()) {
    const byId = new Map();
    for (const f of folders) {
        if (!f.files || !f.files.length) continue;
        if (!byId.has(f.id)) byId.set(f.id, []);
        byId.get(f.id).push(f);
    }
    const used = new Set();
    const rows = [];
    for (const r of sqlRows) {
        const meta = _meta(r);
        const contact = r.direction === 'incoming' ? r.from_uri : r.to_uri;
        const ids = [];
        for (const id of [meta.transfer_id, r.msg_id]) {
            if (id && ids.indexOf(String(id)) === -1) ids.push(String(id));
        }
        let found = null;
        for (const id of ids) {
            const candidates = (byId.get(id) || []).filter((f) => !used.has(f.path));
            if (!candidates.length) continue;
            found = candidates.find((f) => f.peer === contact) || candidates[0];
            break;
        }
        if (!found) continue;
        used.add(found.path);
        let filename = meta.filename || _largest(found.files);
        if (filename.endsWith('.asc')) filename = filename.slice(0, -4);
        rows.push({
            id: r.msg_id,
            msgId: r.msg_id,
            contact: contact || found.peer,
            type: fileKind(r.category, meta.filetype, filename),
            size: found.files.reduce((s, f) => s + (Number(f.size) || 0), 0),
            timeMs: _timeMs(r) || found.mtimeMs || 0,
            onServer: _onServer(meta, nowMs),
            leftover: false,
            folder: found.path,
            files: found.files,
            filename,
        });
    }
    return rows;
}

// The rows of a type, a contact, older than so many days; null is any.
function select(rows, {kind = null, contact = null, olderThanDays = null} = {}, nowMs = Date.now()) {
    const cutoff = olderThanDays ? nowMs - olderThanDays * DAY_MS : null;
    return rows.filter((r) => (kind == null || r.type === kind)
        && (contact == null || r.contact === contact)
        && (cutoff == null || r.timeMs < cutoff));
}

function totalSize(rows) {
    return rows.reduce((s, r) => s + r.size, 0);
}

// [{value, size, files}] largest first.
function sizeBy(rows, key) {
    const map = new Map();
    for (const r of rows) {
        const v = r[key];
        const e = map.get(v) || {value: v, size: 0, files: 0};
        e.size += r.size;
        e.files += 1;
        map.set(v, e);
    }
    return Array.from(map.values()).sort((a, b) => b.size - a.size || String(a.value).localeCompare(String(b.value)));
}

function _iso(ms) {
    return new Date(ms).toISOString();
}

// The payload announcing a purge made with these filters. The age becomes an
// absolute `until`, so a device that receives it later removes the same files.
function buildPayload({kind = null, contact = null, olderThanDays = null, deviceId, id, nowMs = Date.now()}) {
    const criteria = {until: _iso(olderThanDays ? nowMs - olderThanDays * DAY_MS : nowMs)};
    if (kind) criteria.category = kind;
    if (contact) criteria.contact = contact;
    return {
        v: VERSION,
        files_purge_id: id,
        device_id: deviceId,
        timestamp: _iso(nowMs),
        criteria,
    };
}

// Parse a received body into {payload} or {error}.
function parse(content) {
    let p = content;
    if (typeof p === 'string') {
        try { p = JSON.parse(p); } catch (e) { return {error: 'body is not JSON'}; }
    }
    if (!p || typeof p !== 'object') return {error: 'body is not an object'};
    const c = p.criteria;
    if (!c || typeof c !== 'object' || Array.isArray(c)) return {error: 'no criteria object'};
    if (c.ids != null) return {error: 'selection by message ids is not supported, only criteria'};
    const untilMs = typeof c.until === 'string' ? Date.parse(c.until) : NaN;
    if (!Number.isFinite(untilMs)) return {error: 'missing or bad until'};
    let fromMs = null;
    if (c.from != null && c.from !== '') {
        fromMs = Date.parse(c.from);
        if (!Number.isFinite(fromMs)) return {error: 'bad from'};
    }
    if (c.category != null && c.category !== '' && KINDS.indexOf(String(c.category)) === -1) {
        return {error: 'unknown category ' + c.category};
    }
    if (c.availability != null && c.availability !== '' && ['server', 'here'].indexOf(String(c.availability)) === -1) {
        return {error: 'unknown availability ' + c.availability};
    }
    return {
        payload: {
            id: p.files_purge_id || '(no id)',
            deviceId: p.device_id || null,
            criteria: {
                untilMs,
                fromMs,
                category: c.category ? String(c.category) : null,
                contact: c.contact ? String(c.contact) : null,
                availability: c.availability ? String(c.availability) : null,
            },
        },
    };
}

// The rows a received purge selects: never a leftover. contactUris: every URI
// of the contact named, or null for all contacts.
function matches(rows, criteria, contactUris = null) {
    const uris = criteria.contact ? new Set(contactUris && contactUris.length ? contactUris : [criteria.contact]) : null;
    return rows.filter((r) => !r.leftover
        && r.timeMs < criteria.untilMs
        && (criteria.fromMs == null || r.timeMs >= criteria.fromMs)
        && (!criteria.category || r.type === criteria.category)
        && (!criteria.availability || (criteria.availability === 'server') === r.onServer)
        && (!uris || uris.has(r.contact)));
}

// "video, all contacts, before 2026-05-02"
function describe(criteria) {
    const parts = [criteria.category || 'all types', criteria.contact || 'all contacts'];
    if (criteria.availability) parts.push(criteria.availability === 'server' ? 'also on the server' : 'only here');
    parts.push('before ' + new Date(criteria.untilMs).toISOString().slice(0, 10));
    return parts.join(', ');
}

module.exports = {
    CONTENT_TYPE,
    API_CONTENT_TYPE,
    VERSION,
    KINDS,
    KIND_LABELS,
    AGES,
    fileKind,
    buildRows,
    select,
    totalSize,
    sizeBy,
    buildPayload,
    parse,
    matches,
    describe,
};
