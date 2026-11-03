/*
 * keyReconcile.js
 *
 * This device holds a PGP key and the account storage escrow (keys/pgp-private)
 * holds another one: which is the account's key? Same rules as Blink (Cocoa and
 * Qt, KeyEscrow.reconcile_decision), so a profile behaves the same everywhere.
 *
 * Where the local key came from is recorded when it is installed (provenance):
 *
 *   {fingerprint, source: 'generated' | 'restored' | 'imported' | 'kept',
 *    escrow_known: bool, escrow_fingerprint: fp | null, at: iso}
 *
 * escrow_known says whether the storage had answered when the key was installed,
 * escrow_fingerprint which key it held then (null: none). A key generated before
 * the storage answered was made blind: a different escrow is the account's real
 * key, not an older one to be replaced. 'kept' records that the user chose this
 * device's key over an escrow, so the question is not asked again.
 *
 * Decision, when the two keys differ:
 *   1. generated blind                          -> 'adopt' the escrowed key
 *   2. installed knowing that very escrow       -> null (already decided)
 *   3. otherwise, by the keys' creation dates:
 *        the escrowed key is newer              -> 'adopt'
 *        ours is newer, or a date is unknown    -> 'ask'
 * The local key is never kept over an escrow without the user ('ask'), and an
 * adopted escrow never deletes the local key (the caller archives it).
 *
 * No React Native imports: runs under node.
 */

'use strict';

function cleanFingerprint(fp) {
    return fp ? String(fp).replace(/\s+/g, '').toUpperCase() : null;
}

// creationTime as react-native-fast-openpgp reports it (Go's time format,
// "2023-07-22 18:24:34 +0000 UTC", or ISO 8601) -> Date, or null.
function parseCreationTime(value) {
    if (!value) return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    const text = String(value).trim();
    let ms = Date.parse(text);
    if (isNaN(ms)) {
        const m = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*([+-]\d{2}):?(\d{2})?/);
        if (m) ms = Date.parse(m[1] + 'T' + m[2] + m[3] + ':' + (m[4] || '00'));
    }
    return isNaN(ms) ? null : new Date(ms);
}

function provenanceRecord(fingerprint, source, storageState, escrowFingerprint, now) {
    const known = storageState === 'present' || storageState === 'absent';
    return {
        fingerprint: cleanFingerprint(fingerprint),
        source: source,
        escrow_known: known,
        escrow_fingerprint: known ? cleanFingerprint(escrowFingerprint) : null,
        at: (now || new Date()).toISOString(),
    };
}

function day(date) {
    return date.toISOString().slice(0, 10);
}

/*
 * local, escrow: {fingerprint, created (Date|null)}
 * provenance: the record of the local key, or null (unknown, or of another key)
 * -> {action: null | 'adopt' | 'ask', reason}
 */
function decide(local, escrow, provenance) {
    const localFp = cleanFingerprint(local && local.fingerprint);
    const escrowFp = cleanFingerprint(escrow && escrow.fingerprint);
    if (!localFp || !escrowFp || localFp === escrowFp) return {action: null, reason: null};
    if (provenance && provenance.fingerprint !== localFp) provenance = null;

    if (provenance && provenance.source === 'generated' && !provenance.escrow_known) {
        return {action: 'adopt', reason: 'the key of this device was generated before the account storage had answered'};
    }
    if (provenance && provenance.escrow_known && provenance.escrow_fingerprint === escrowFp) {
        return {action: null, reason: 'the key of this device was installed knowing the escrow of key ' + escrowFp.slice(-16)};
    }
    const lc = local.created, ec = escrow.created;
    if (lc && ec) {
        if (ec > lc) {
            return {action: 'adopt', reason: 'the escrowed key is newer (created ' + day(ec) + ', the key of this device ' + day(lc) + ')'};
        }
        return {action: 'ask', reason: 'the key of this device is newer (created ' + day(lc) + ', the escrowed key ' + day(ec) + ')'};
    }
    return {action: 'ask', reason: 'the creation date of a key could not be read'};
}

module.exports = {
    cleanFingerprint,
    parseCreationTime,
    provenanceRecord,
    decide,
};
