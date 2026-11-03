import React, { useCallback, useEffect, useRef, useState } from 'react';
import ThemedModalSurface from './ThemedModalSurface';
import PropTypes from 'prop-types';
import {
    Alert,
    Dimensions,
    Keyboard,
    KeyboardAvoidingView,
    Modal,
    Platform,
    Pressable,
    ScrollView,
    StyleSheet,
    View,
} from 'react-native';
import { ActivityIndicator, Button, Chip, Divider, IconButton, Text, TextInput } from 'react-native-paper';
import Share from 'react-native-share';

import { getModalColors } from '../paperTheme';
import utils from '../utils';
import storage from '../storage';
import containerStyles from '../assets/styles/ContainerStyles';
import styles from '../assets/styles/blink/_DeleteMessageModal.scss';

// Temporary call links (SylkServer call_links.py): <publicUrl>/call/<token>@anonymous.invalid
// calls this account until the link expires, without showing the caller our
// address. Listed, created, renamed, extended and removed over the sylkrtc
// account-call-links request (react-native-sylkrtc patch: account.callLinks).

const LINK_DOMAIN = 'anonymous.invalid';
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const VALIDITY = [
    ['1 hour', HOUR],
    ['1 day', DAY],
    ['3 days', 3 * DAY],
    ['1 week', 7 * DAY],
    ['1 month', 30 * DAY],
    ['1 year', 365 * DAY],
];
const DEFAULT_VALIDITY = 3 * DAY;

function when(ms) {
    if (!ms) return '';
    try {
        return new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    } catch (e) {
        return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
    }
}

const CallLinksModal = ({ show, close, accountId, publicUrl, callLinks, notificationCenter }) => {
    const colors = getModalColors();
    const [links, setLinks] = useState([]);
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState(null);         // {text, error}
    const [newName, setNewName] = useState('');
    const [validity, setValidity] = useState(DEFAULT_VALIDITY);
    const [editing, setEditing] = useState(null);       // {id, name}
    const [extending, setExtending] = useState(null);   // link id
    // the creation form replaces the list, from New link until created or cancelled
    const [creating, setCreating] = useState(false);
    // The last list known for the account, cached locally (callLinks:<account>)
    // and shown at once; the server answer replaces it only when it differs.
    const shownRef = useRef(null);      // JSON of the list on screen

    const cacheKey = accountId ? 'callLinks:' + accountId : null;

    const applyLinks = useCallback((list) => {
        const json = JSON.stringify(list || []);
        if (json === shownRef.current) return;
        shownRef.current = json;
        setLinks(list || []);
        if (cacheKey) {
            storage.set(cacheKey, list || []).catch(() => {});
        }
    }, [cacheKey]);

    const linkUrl = useCallback((link) => {
        const base = String(publicUrl || '').replace(/\/+$/, '');
        return `${base}/call/${link.token}@${LINK_DOMAIN}`;
    }, [publicUrl]);

    const run = useCallback(async (action, options, done) => {
        setBusy(true);
        try {
            const answer = await callLinks(action, options || {});
            applyLinks(answer.links || []);
            if (done) done(answer);
        } catch (e) {
            setStatus({ text: (e && e.message) || 'The server did not answer', error: true });
        } finally {
            setBusy(false);
        }
    }, [callLinks, applyLinks]);

    // another account: forget the list on screen, its cache is read on show
    useEffect(() => {
        shownRef.current = null;
        setLinks([]);
    }, [cacheKey]);

    useEffect(() => {
        if (!show) return undefined;
        let answered = false;
        let cancelled = false;
        setStatus(null);
        setCreating(false);
        setEditing(null);
        setExtending(null);
        if (shownRef.current === null) {
            setLoading(true);       // spinner only while nothing is known yet
        }
        if (cacheKey && shownRef.current === null) {
            storage.get(cacheKey).then((cached) => {
                // the server may have answered first: its list wins
                if (cancelled || answered || !Array.isArray(cached)) return;
                shownRef.current = JSON.stringify(cached);
                setLinks(cached);
                setLoading(false);
            }).catch(() => {});
        }
        run('list', {}, (answer) => {
            answered = true;
            if (!(answer.links || []).length) {
                setStatus({ text: 'No links yet. Press New link and give it to whom you want to be able to call you.' });
            }
        }).finally(() => {
            // not 'answered' on failure: offline, the cached list still shows
            if (!cancelled) setLoading(false);
        });
        return () => { cancelled = true; };
    }, [show, run, cacheKey]);


    const copy = (link, text) => {
        utils.copyToClipboard(linkUrl(link));
        setStatus({ text: text || `Link for “${link.name}” copied` });
    };

    const share = (link) => {
        Share.open({
            subject: 'Call me',
            message: `You can call me using a Web browser at ${linkUrl(link)} until ${when(link.expires)}.`,
        }).catch(() => {});
    };

    const create = () => {
        const name = newName.trim();
        if (!name || busy) return;
        Keyboard.dismiss();
        run('create', { name, expires: Date.now() + validity }, (answer) => {
            setNewName('');
            setCreating(false);
            if (answer.link) {
                copy(answer.link, `Link for “${answer.link.name}” created and copied`);
                if (notificationCenter) {
                    notificationCenter().postSystemNotification('Call link', { body: `Link for ${answer.link.name} copied to the clipboard` });
                }
            }
        });
    };

    const startCreating = () => {
        setEditing(null);
        setExtending(null);
        setStatus(null);
        setCreating(true);
    };

    const cancelCreating = () => {
        Keyboard.dismiss();
        setNewName('');
        setCreating(false);
    };

    const saveName = () => {
        if (!editing) return;
        const link = links.find((item) => item.id === editing.id);
        const name = editing.name.trim();
        setEditing(null);
        if (!link || !name || name === link.name) return;
        run('update', { id: link.id, name }, () => setStatus({ text: `Renamed to “${name}”` }));
    };

    const extend = (link, ms) => {
        setExtending(null);
        run('update', { id: link.id, expires: Date.now() + ms }, (answer) => {
            const updated = answer.link || link;
            setStatus({ text: `“${updated.name}” is valid until ${when(updated.expires)}` });
        });
    };

    const remove = (link) => {
        Alert.alert('Remove link', `Remove the link for “${link.name}”? It can no longer be used to call you.`, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Remove', style: 'destructive', onPress: () => run('remove', { id: link.id }, () => setStatus({ text: `Link for “${link.name}” removed` })) },
        ]);
    };

    if (!show) return null;

    // 'screen', not 'window': with adjustResize the window shrinks while the
    // keyboard is up, which flipped landscape and the list height, re-laid out
    // the surface, moved the focused input and toggled the keyboard in a loop.
    const { width, height } = Dimensions.get('screen');
    const landscape = width > height;
    const surfaceExtra = landscape ? { alignSelf: 'center', width: Math.min(560, width * 0.85) } : null;
    const listMaxHeight = Math.max(160, height * (landscape ? 0.4 : 0.42));

    const row = (link, index) => {
        const isEditing = editing && editing.id === link.id;
        // the cached list may be old: expiry is also judged here
        const expired = link.expired || (link.expires && link.expires < Date.now());
        return (
            <View key={link.id}>
                {index > 0 ? <Divider /> : null}
                <View style={{ paddingVertical: 6, paddingHorizontal: 4, opacity: expired ? 0.6 : 1 }}>
                    {isEditing ? (
                        <TextInput
                            dense
                            mode="outlined"
                            value={editing.name}
                            maxLength={100}
                            autoFocus
                            onChangeText={(name) => setEditing({ id: link.id, name })}
                            onSubmitEditing={saveName}
                            onBlur={saveName}
                            returnKeyType="done"
                        />
                    ) : (
                        <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '600' }} onPress={() => setEditing({ id: link.id, name: link.name })}>
                            {link.name}
                        </Text>
                    )}
                    <Text style={{ fontSize: 12, color: colors.textSecondary, flexShrink: 1 }}>
                        {expired ? 'Expired ' : 'Valid until '}{when(link.expires)}
                        {'  ·  '}{link.calls ? `${link.calls} ${link.calls === 1 ? 'call' : 'calls'}, last ${when(link.last_call)}` : 'not called yet'}
                    </Text>
                    {/* wrapped in full: selectable breaks numberOfLines/ellipsizeMode
                        on Android and the URL was cut at the row edge.
                        Long press copies, like the copy button */}
                    <Text style={{ fontSize: 12, color: colors.link, flexShrink: 1 }}
                          onLongPress={expired ? undefined : () => copy(link)}>
                        {linkUrl(link)}
                    </Text>
                    <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: -8 }}>
                        <IconButton icon="content-copy" size={20} disabled={expired || busy} onPress={() => copy(link)} accessibilityLabel={`Copy the link for ${link.name}`} />
                        <IconButton icon="share-variant" size={20} disabled={expired || busy} onPress={() => share(link)} accessibilityLabel={`Share the link for ${link.name}`} />
                        <IconButton icon="pencil" size={20} disabled={busy} onPress={() => setEditing({ id: link.id, name: link.name })} accessibilityLabel={`Rename ${link.name}`} />
                        <IconButton icon="clock-plus-outline" size={20} disabled={busy} onPress={() => setExtending(extending === link.id ? null : link.id)} accessibilityLabel={`Change how long ${link.name} is valid`} />
                        <View style={{ flex: 1 }} />
                        <IconButton icon="delete-outline" size={20} disabled={busy} onPress={() => remove(link)} accessibilityLabel={`Remove ${link.name}`} />
                    </View>
                    {extending === link.id ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
                            <Text style={{ fontSize: 12, alignSelf: 'center', marginRight: 6, color: colors.textSecondary }}>Valid for</Text>
                            {VALIDITY.map(([label, ms]) => (
                                <Chip key={label} compact style={{ margin: 2 }} onPress={() => extend(link, ms)}>{label}</Chip>
                            ))}
                        </View>
                    ) : null}
                </View>
            </View>
        );
    };

    return (
        <Modal
            style={containerStyles.container}
            visible={show}
            transparent
            animationType="fade"
            onRequestClose={close}
            supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
        >
            {/* Sibling backdrop behind the surface instead of TouchableWithoutFeedback
                wrappers: those grab the responder at touch start and the list
                ScrollView loses pans on Android (same fix as PreferencesModal,
                SwitchAccountModal, EditContactModal). */}
            <View style={containerStyles.overlay}>
                <Pressable style={StyleSheet.absoluteFillObject} onPress={close} accessibilityLabel="Close" />
                    {/* Android: adjustResize already resizes the window; KAV 'height'
                        on top of it oscillates with the keyboard */}
                    <KeyboardAvoidingView
                        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                        keyboardVerticalOffset={Platform.OS === 'ios' ? 60 : 0}
                    >
                            <ThemedModalSurface style={[containerStyles.modalSurface, surfaceExtra]}>
                                <Text style={containerStyles.title}>Temporary links</Text>
                                <Text style={[styles.body, { fontSize: 13 }]}>
                                    Links that call {accountId} for a limited time, without showing your address to the caller.
                                </Text>

                                {creating ? (
                                    <View style={{ marginHorizontal: 8, marginTop: 4 }}>
                                        <TextInput
                                            dense
                                            mode="outlined"
                                            label="Who is the link for"
                                            value={newName}
                                            maxLength={100}
                                            autoFocus
                                            onChangeText={setNewName}
                                            onSubmitEditing={create}
                                            returnKeyType="done"
                                        />
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>
                                            {VALIDITY.map(([label, ms]) => (
                                                <Chip key={label} compact selected={validity === ms} showSelectedCheck={false}
                                                      mode={validity === ms ? 'flat' : 'outlined'} style={{ margin: 2 }}
                                                      onPress={() => setValidity(ms)}>
                                                    {label}
                                                </Chip>
                                            ))}
                                        </View>
                                    </View>
                                ) : (
                                    <View style={{ marginHorizontal: 8, marginTop: 4 }}>
                                        <Button mode="contained" icon="plus" disabled={busy || loading} onPress={startCreating}>
                                            New link
                                        </Button>
                                    </View>
                                )}

                                {status ? (
                                    <Text style={{ fontSize: 13, textAlign: 'center', marginTop: 8, marginHorizontal: 8,
                                                   color: status.error ? '#c62828' : colors.textSecondary }}>
                                        {status.text}
                                    </Text>
                                ) : null}

                                {creating ? null : loading ? (
                                    <ActivityIndicator style={{ marginVertical: 16 }} />
                                ) : links.length ? (
                                    <ScrollView style={{ maxHeight: listMaxHeight, marginHorizontal: 8, marginTop: 6 }} keyboardShouldPersistTaps="handled">
                                        {links.map(row)}
                                    </ScrollView>
                                ) : null}

                                {creating ? (
                                    <View style={[styles.buttonRow, { marginTop: 8, marginBottom: 12 }]}>
                                        <Button mode="outlined" style={styles.button} onPress={cancelCreating}>Cancel</Button>
                                        <Button mode="contained" style={styles.button} icon="link-plus"
                                                disabled={!newName.trim() || busy} loading={busy} onPress={create}>
                                            Create
                                        </Button>
                                    </View>
                                ) : (
                                    <View style={[styles.buttonRow, { marginTop: 8, marginBottom: 12 }]}>
                                        <Button mode="outlined" style={styles.button} onPress={close}>Close</Button>
                                    </View>
                                )}
                            </ThemedModalSurface>
                    </KeyboardAvoidingView>
            </View>
        </Modal>
    );
};

CallLinksModal.propTypes = {
    show: PropTypes.bool,
    close: PropTypes.func.isRequired,
    accountId: PropTypes.string,
    publicUrl: PropTypes.string,
    // (action, options) => Promise of {action, code, link, links}; app.callLinks
    callLinks: PropTypes.func.isRequired,
    notificationCenter: PropTypes.func,
};

export default CallLinksModal;
