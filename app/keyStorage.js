/*
 * keyStorage.js
 *
 * The account's PGP key escrow in the SylkServer account storage
 * (keys/pgp-private), as Sylk Mobile sees it.
 *
 * Spec: SylkServer docs/PRIVATE-KEY-STORAGE.md. The account storage is the
 * only escrow (the old `keys` attribute on our own XCAP contact is no longer
 * read or written). The object is a JSON record:
 *
 *   {private_key: <encrypted with the account password>, public_key: <armored>,
 *    device: "motorola razr 60 ultra", timestamp: "2026-07-10T12:44:19.049Z"}
 *
 * Blink talks to the storage over HTTP; WebSocket clients use two requests
 * (SylkServer private_key.py, react-native-sylkrtc account.fetchPrivateKey /
 * storePrivateKey). The data travels base64 encoded.
 *
 * What to do with the record (restore, replace, re-encrypt) stays app.js's
 * business (_keyEscrowEnsure).
 *
 * A write is conditional on what the storage last said: ifMatch its etag, or
 * ifNoneMatch '*' when it keeps none. A 412 means another device wrote first:
 * the record is fetched again and the caller decides again.
 *
 * State of the account:
 *   null         not asked yet
 *   pending      asked, no answer yet
 *   present      the storage keeps an escrow record (record, etag, storedBy)
 *   absent       it keeps none
 *   invalid      it keeps something that is not an escrow record
 *   failed       no answer (connection, server error): asked again when needed
 *   unsupported  the server has no account storage
 *
 * No React Native imports: transport, base64 and the log are injected, so the
 * whole state machine runs under node.
 */

'use strict';

const KEYS_NAMESPACE = 'keys';
const KEY_OBJECT = 'pgp-private';
const KEY_CONTENT_TYPE = 'application/json';
const ANSWERED = ['present', 'absent', 'invalid', 'unsupported'];

// UTF-8 text <-> base64, given latin-1 btoa/atob (base-64, or the browser's)
function textToBase64(text, btoa) {
    return btoa(unescape(encodeURIComponent(String(text))));
}

function base64ToText(b64, atob) {
    const bytes = atob(String(b64 || ''));
    try { return decodeURIComponent(escape(bytes)); } catch (e) { return bytes; }
}

// The escrow record in a text, or null when it is not one.
function parseRecord(text) {
    let record = null;
    try { record = typeof text === 'string' ? JSON.parse(text) : text; } catch (e) { return null; }
    if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
    if (typeof record.private_key !== 'string' || typeof record.public_key !== 'string') return null;
    return record;
}

/*
 * opts:
 *   transport: {fetch(etag) -> Promise<privateKey>, store(options) -> Promise<privateKey>}
 *              privateKey = {etag, code, error, data, deviceId, deviceName, ...}; rejects on
 *              a request error
 *   btoa, atob   latin-1 base64 (base-64)
 *   deviceId     this device (X-Sylk-Device-Id): its own changes are ignored
 *   deviceName   "Sylk on motorola razr 60 ultra (Android)"
 *   log(line)
 */
class KeyStore {
    constructor(opts) {
        opts = opts || {};
        this.transport = opts.transport || null;
        this.btoa = opts.btoa;
        this.atob = opts.atob;
        this.deviceId = opts.deviceId ? String(opts.deviceId) : null;
        this.deviceName = opts.deviceName || null;
        this._log = opts.log || (() => {});
        this._listeners = new Set();
        this.setAccount(null);
    }

    log(line) { try { this._log('[keys] [storage] ' + line); } catch (e) { /* never */ } }

    setAccount(account) {
        this.account = account || null;
        this.state = null;
        this.record = null;
        this.etag = null;
        this.storedBy = null;
        this.reason = null;
        this._fetching = null;
    }

    setTransport(transport) { this.transport = transport || null; }

    answered() { return ANSWERED.indexOf(this.state) > -1 || this.state === 'failed'; }

    // Whether the storage has said what it keeps (or that there is none to ask).
    // Unlike answered(), 'failed' is not knowing: a fetch that failed or timed out
    // says nothing about whether an escrow exists, so nothing may be decided on it
    // (no import-key modal, no key generated).
    known() { return ANSWERED.indexOf(this.state) > -1; }

    writable() { return !!this.transport && (this.state === 'present' || this.state === 'absent'); }

    subscribe(fn) {
        this._listeners.add(fn);
        return () => this._listeners.delete(fn);
    }

    _set(state, values) {
        const before = this.state + '#' + this.etag;
        this.state = state;
        if (values) Object.assign(this, values);
        if (before !== this.state + '#' + this.etag) {
            for (const fn of Array.from(this._listeners)) {
                try { fn(this.state, this); } catch (e) { this.log('listener error ' + (e && e.message)); }
            }
        }
    }

    _storedBy(privateKey) {
        return privateKey.deviceName || (privateKey.deviceId ? 'device ' + String(privateKey.deviceId).slice(0, 8) : null);
    }

    // Ask the storage what it keeps. One request at a time; resolves with the state.
    fetch(reason) {
        if (!this.transport && this.account && this._noTransportLogged !== this.account) {
            // react-native-sylkrtc without fetchPrivateKey (patch not applied), or no connection yet
            this._noTransportLogged = this.account;
            this.log('cannot ask for the escrow of ' + this.account + ' (' + reason + '): no transport (account.fetchPrivateKey missing?)');
        }
        if (!this.transport || !this.account) return Promise.resolve(this.state);
        if (this._fetching) return this._fetching;
        const account = this.account;
        const etag = this.state === 'present' ? this.etag : null;
        if (this.state === null) this.state = 'pending';
        this.log('fetching the escrow of ' + account + ' (' + reason + ')');
        this._fetching = this.transport.fetch(etag).then((privateKey) => {
            if (account !== this.account) return this.state;
            privateKey = privateKey || {};
            const code = privateKey.code;
            if (code === 200) {
                const record = parseRecord(base64ToText(privateKey.data, this.atob));
                if (!record) {
                    this._set('invalid', {record: null, etag: privateKey.etag, storedBy: this._storedBy(privateKey),
                                          reason: 'the stored object is not an escrow record'});
                    this.log('ERROR ' + account + ': ' + this.reason);
                } else {
                    this._set('present', {record: record, etag: privateKey.etag, storedBy: this._storedBy(privateKey), reason: null});
                    this.log(account + ': escrow written ' + (record.timestamp || '?') + ' by "' + (record.device || '?')
                        + '", stored by ' + (this.storedBy || '?') + ' (etag ' + this.etag + ')');
                }
            } else if (code === 304) {
                // unchanged
            } else if (code === 404 && /disabled/.test(String(privateKey.error || ''))) {
                this._set('unsupported', {record: null, etag: null, reason: 'the server has no account storage'});
            } else if (code === 404) {
                this._set('absent', {record: null, etag: null, storedBy: null, reason: null});
                this.log(account + ': no escrow');
            } else {
                this._failed('HTTP ' + code + (privateKey.error ? ' ' + privateKey.error : ''));
            }
            return this.state;
        }, (error) => {
            if (account === this.account) this._failed(String((error && error.message) || error));
            return this.state;
        }).then((state) => {
            this._fetching = null;
            return state;
        });
        return this._fetching;
    }

    _failed(reason) {
        if (ANSWERED.indexOf(this.state) > -1) {
            // what was known stays known: a failed refresh says nothing new
            this.reason = reason;
            this.log('could not refresh the escrow of ' + this.account + ', keeping what was known (' + reason + ')');
            return;
        }
        this._set('failed', {reason: reason});
        this.log('could not read the escrow of ' + this.account + ': ' + reason);
    }

    // Write an escrow record (an object or its JSON text). Resolves {ok, code}.
    store(record, reason) {
        if (!this.writable()) return Promise.resolve({ok: false, code: null});
        const account = this.account;
        const text = typeof record === 'string' ? record : JSON.stringify(record);
        const options = {
            data: textToBase64(text, this.btoa),
            contentType: KEY_CONTENT_TYPE,
            deviceId: this.deviceId || undefined,
            deviceName: this.deviceName || undefined,
        };
        if (this.state === 'present') options.ifMatch = '"' + this.etag + '"';
        else options.ifNoneMatch = '*';
        return this.transport.store(options).then((privateKey) => {
            privateKey = privateKey || {};
            const code = privateKey.code;
            if (code === 200 || code === 201) {
                if (account === this.account) {
                    this._set('present', {record: parseRecord(text), etag: privateKey.etag,
                                          storedBy: this.deviceName || this.deviceId, reason: null});
                }
                this.log(account + ': escrow ' + (code === 201 ? 'created' : 'replaced') + ' (' + reason + ', '
                    + text.length + ' bytes, etag ' + privateKey.etag + ')');
                return {ok: true, code: code};
            }
            if (code === 412) {
                this.log(account + ': another device wrote the escrow first (' + reason + '), fetching it again');
                return this.fetch('written by another device meanwhile').then(() => ({ok: false, code: code}));
            }
            this.log('ERROR ' + account + ': the escrow could not be written (' + reason + '): '
                + (code || '?') + ' ' + (privateKey.error || ''));
            return {ok: false, code: code};
        }, (error) => {
            this.log('ERROR ' + account + ': the escrow could not be written (' + reason + '): '
                + ((error && error.message) || error));
            return {ok: false, code: null};
        });
    }

    // application/sylk-storage-changed: true when it is about the escrow and
    // made by another device (a fetch is then on its way).
    handleChanged(content) {
        let data = null;
        try { data = JSON.parse(typeof content === 'string' ? content : String(content || '')); } catch (e) { return false; }
        if (!data || data.namespace !== KEYS_NAMESPACE || data.id !== KEY_OBJECT) return false;
        const own = !!data.device_id && !!this.deviceId && String(data.device_id) === this.deviceId;
        this.log('the escrow of ' + this.account + ' was ' + (data.op === 'put' ? 'replaced' : 'deleted') + ' by '
            + (own ? 'this device' : (data.device_name || 'device ' + String(data.device_id || '?').slice(0, 8))));
        if (own) return false;
        this.fetch('changed on another device');
        return true;
    }
}

module.exports = {
    KEYS_NAMESPACE,
    KEY_OBJECT,
    KEY_CONTENT_TYPE,
    textToBase64,
    base64ToText,
    parseRecord,
    KeyStore,
};
