// FreeUpSpaceModal.js
//
// Storage → Free up space. The files of file transfers on this device, by
// contact (largest first), type and age, and one button to remove the
// selection. Only the files go: the messages stay, and a file the server
// still has is downloaded again with a tap on its bubble. With "Also on my
// other devices" the criteria go to the other devices of the account
// (application/sylk-files-purge), which remove the same files.
//
// "All videos older than 6 months": tap Videos, tap 6 months, tap Delete,
// confirm.
//
// The pure selection lives in ../filesPurge.js; app.js scans the disk
// (loadFreeSpaceInventory) and removes the files (freeUpSpace).

import React, { Component } from 'react';
import ThemedModalSurface from './ThemedModalSurface';
import { getModalColors } from '../paperTheme';
import PropTypes from 'prop-types';
import autoBind from 'auto-bind';
import { View, Platform, Modal, KeyboardAvoidingView, ScrollView, StyleSheet, Dimensions, Pressable } from 'react-native';
import { Text, Button, ActivityIndicator } from 'react-native-paper';
import PlatformToggle from './PlatformToggle';
import utils from '../utils';
import filesPurge from '../filesPurge';

import containerStyles from '../assets/styles/ContainerStyles';

const styles = StyleSheet.create({
    titleContainer: {
        flexDirection: 'column',
        alignItems: 'center',
    },
    total: {
        fontSize: 14,
        textAlign: 'center',
        marginBottom: 6,
    },
    label: {
        fontSize: 13,
        marginLeft: 16,
        marginTop: 8,
    },
    chipRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        marginHorizontal: 10,
    },
    chip: {
        margin: 3,
    },
    dropdown: {
        marginHorizontal: 16,
        marginTop: 4,
    },
    summary: {
        fontSize: 16,
        textAlign: 'center',
        marginTop: 12,
        marginHorizontal: 16,
    },
    warning: {
        fontSize: 13,
        textAlign: 'center',
        marginTop: 4,
        marginHorizontal: 16,
        color: '#e53935',
    },
    hint: {
        fontSize: 12,
        textAlign: 'center',
        marginTop: 4,
        marginHorizontal: 16,
    },
    toggleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginLeft: 10,
        marginTop: 8,
    },
    button: {
        margin: 6,
    },
    buttonRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        paddingBottom: 6,
        marginTop: 4,
    },
});

class FreeUpSpaceModal extends Component {
    constructor(props) {
        super(props);
        autoBind(this);
        this.state = this.defaultState();
        this._seq = 0;
    }

    defaultState() {
        return {
            loading: false,
            busy: false,
            rows: [],
            names: {},
            kind: null,
            contact: null,
            olderThanDays: null,
            announce: true,
            confirm: false,
            contactMenu: false,
            result: null,
        };
    }

    componentDidUpdate(prevProps) {
        if (this.props.show && !prevProps.show) {
            this.setState(this.defaultState(), () => this.load());
        }
    }

    async load(keepResult = false) {
        const seq = ++this._seq;
        this.setState({loading: true, confirm: false, ...(keepResult ? {} : {result: null})});
        let inventory = {rows: [], names: {}};
        try {
            inventory = await this.props.loadInventory();
        } catch (e) {
            console.log('[purge] inventory failed', e && e.message);
        }
        if (seq !== this._seq) return;
        const rows = inventory.rows || [];
        // keep what was chosen as long as something is left in it
        const contact = this.state.contact && rows.some((r) => r.contact === this.state.contact) ? this.state.contact : null;
        this.setState({loading: false, rows, names: inventory.names || {}, contact});
    }

    close() {
        this._seq++;
        this.setState(this.defaultState());
        this.props.close();
    }

    selection() {
        return filesPurge.select(this.state.rows, {kind: this.state.kind, contact: this.state.contact, olderThanDays: this.state.olderThanDays});
    }

    contactLabel(uri) {
        const name = this.state.names[uri];
        return name && name !== uri ? name + ' (' + uri + ')' : uri;
    }

    async remove() {
        if (!this.state.confirm) {
            this.setState({confirm: true});
            return;
        }
        const rows = this.selection();
        if (!rows.length) return;
        this.setState({busy: true, confirm: false});
        let result = null;
        try {
            result = await this.props.freeUpSpace(rows, {
                kind: this.state.kind,
                contact: this.state.contact,
                olderThanDays: this.state.olderThanDays,
            }, this.state.announce);
        } catch (e) {
            console.log('[purge] free up space failed', e && e.message);
        }
        let text = 'Nothing was removed';
        if (result) {
            text = 'Freed ' + utils.formatBytes(result.freed || 0) + ' (' + (result.ids ? result.ids.length : 0) + ' files)';
            if (result.errors) text += ', ' + result.errors + ' could not be removed';
            if (result.announced) text += '. Your other devices were asked to do the same.';
        }
        this.setState({busy: false, result: text});
        this.load(true);
    }

    renderChips(items, selected, onPress) {
        return (
            <View style={styles.chipRow}>
                {items.map((item) => (
                    <Button
                        key={String(item.value)}
                        mode={item.value === selected ? 'contained' : 'outlined'}
                        compact
                        uppercase={false}
                        style={styles.chip}
                        disabled={this.state.busy}
                        onPress={() => onPress(item.value)}
                    >
                        {item.label}
                    </Button>
                ))}
            </View>
        );
    }

    renderContactDropdown(colors) {
        // each filter lists what is left under the others, largest first
        const scoped = filesPurge.select(this.state.rows, {kind: this.state.kind, olderThanDays: this.state.olderThanDays});
        const contacts = filesPurge.sizeBy(scoped, 'contact');
        const options = [{value: null, label: 'All contacts · ' + utils.formatBytes(filesPurge.totalSize(scoped))}]
            .concat(contacts.map((c) => ({value: c.value, label: this.contactLabel(c.value) + ' · ' + utils.formatBytes(c.size)})));
        const current = options.find((o) => o.value === this.state.contact) || options[0];
        return (
            <View style={styles.dropdown}>
                <Button
                    mode="outlined"
                    uppercase={false}
                    disabled={this.state.busy}
                    onPress={() => this.setState({contactMenu: !this.state.contactMenu})}
                    contentStyle={{height: 44, justifyContent: 'space-between'}}
                    labelStyle={{color: colors.textPrimary}}
                    icon={this.state.contactMenu ? 'menu-up' : 'menu-down'}
                >
                    {current.label}
                </Button>
                {this.state.contactMenu ? (
                    <ScrollView
                        style={{maxHeight: 220, marginTop: 4, borderWidth: 1, borderColor: colors.divider, borderRadius: 8, backgroundColor: colors.surface}}
                        nestedScrollEnabled
                    >
                        {options.map((o) => (
                            <Button
                                key={String(o.value)}
                                mode="text"
                                compact
                                uppercase={false}
                                style={{borderRadius: 0}}
                                contentStyle={{justifyContent: 'flex-start', height: 40}}
                                labelStyle={{color: o.value === this.state.contact ? colors.accent : colors.textPrimary, textAlign: 'left'}}
                                onPress={() => this.setState({contact: o.value, contactMenu: false, confirm: false, result: null})}
                            >
                                {o.label}
                            </Button>
                        ))}
                    </ScrollView>
                ) : null}
            </View>
        );
    }

    render() {
        const colors = getModalColors();
        const rows = this.state.rows;
        const selected = this.selection();
        const size = filesPurge.totalSize(selected);
        const lost = selected.filter((r) => !r.onServer);

        const forKinds = filesPurge.select(rows, {contact: this.state.contact, olderThanDays: this.state.olderThanDays});
        const kindSizes = filesPurge.sizeBy(forKinds, 'type');
        const kindItems = [{value: null, label: 'All'}].concat(
            filesPurge.KINDS.filter((k) => kindSizes.some((e) => e.value === k) || k === this.state.kind)
                .map((k) => {
                    const e = kindSizes.find((x) => x.value === k);
                    return {value: k, label: filesPurge.KIND_LABELS[k] + ' ' + utils.formatBytes(e ? e.size : 0)};
                }));

        const forAges = filesPurge.select(rows, {kind: this.state.kind, contact: this.state.contact});
        const ageItems = filesPurge.AGES
            .filter((a) => a.days == null || a.days === this.state.olderThanDays || filesPurge.select(forAges, {olderThanDays: a.days}).length)
            .map((a) => ({value: a.days, label: a.label}));

        const deleteLabel = this.state.confirm ? 'Confirm' : 'Delete ' + selected.length + ' files';

        return (
            <Modal
                style={containerStyles.container}
                visible={!!this.props.show}
                transparent
                animationType="fade"
                onRequestClose={this.close}
                supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
            >
                <View style={containerStyles.overlay}>
                    {/* Backdrop behind the card instead of TouchableWithoutFeedback wrappers: those grab the responder at touch start and the ScrollView loses pans on Android (see PreferencesModal). */}
                    <Pressable style={StyleSheet.absoluteFillObject} onPress={this.close} accessibilityLabel="Close" />
                        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={Platform.OS === 'ios' ? 60 : 20}>
                                <ThemedModalSurface style={containerStyles.modalSurface}>
                                    <ScrollView style={{maxHeight: Math.round(Dimensions.get('window').height * 0.65)}} keyboardShouldPersistTaps="handled">
                                        <View style={styles.titleContainer}>
                                            <Text style={containerStyles.title}>Free up space</Text>
                                        </View>

                                        {this.state.loading && !rows.length ? (
                                            <View style={{padding: 20, alignItems: 'center'}}>
                                                <ActivityIndicator />
                                                <Text style={[styles.hint, {color: colors.textSecondary}]}>Measuring files…</Text>
                                            </View>
                                        ) : !rows.length ? (
                                            <Text style={styles.summary}>No files of file transfers are stored on this device.</Text>
                                        ) : (
                                            <>
                                                <Text style={[styles.total, {color: colors.textSecondary}]}>
                                                    {utils.formatBytes(filesPurge.totalSize(rows)) + ' in ' + rows.length + ' files on this device'}
                                                </Text>

                                                <Text style={[styles.label, {color: colors.textSecondary}]}>Contact</Text>
                                                {this.renderContactDropdown(colors)}

                                                <Text style={[styles.label, {color: colors.textSecondary}]}>Type</Text>
                                                {this.renderChips(kindItems, this.state.kind, (kind) => this.setState({kind, confirm: false, result: null}))}

                                                <Text style={[styles.label, {color: colors.textSecondary}]}>Older than</Text>
                                                {this.renderChips(ageItems, this.state.olderThanDays, (olderThanDays) => this.setState({olderThanDays, confirm: false, result: null}))}

                                                <Text style={[styles.summary, {color: colors.textPrimary}]}>
                                                    {selected.length + ' files, ' + utils.formatBytes(size)}
                                                </Text>
                                                {lost.length ? (
                                                    <Text style={styles.warning}>
                                                        {lost.length + ' of them (' + utils.formatBytes(filesPurge.totalSize(lost)) + ') are no longer on the server and will be lost'}
                                                    </Text>
                                                ) : null}
                                                <Text style={[styles.hint, {color: colors.textSecondary}]}>
                                                    The messages stay. Files still on the server can be downloaded again.
                                                </Text>

                                                <PlatformToggle
                                                    value={this.state.announce}
                                                    onValueChange={() => this.setState({announce: !this.state.announce})}
                                                    label="Also on my other devices"
                                                    style={styles.toggleRow}
                                                />
                                            </>
                                        )}

                                    </ScrollView>
                                    {this.state.result ? (
                                        <Text style={[styles.hint, {color: colors.textPrimary, marginTop: 10}]}>{this.state.result}</Text>
                                    ) : null}

                                    <View style={styles.buttonRow}>
                                        <Button mode="outlined" style={styles.button} onPress={this.close} disabled={this.state.busy}>
                                            Close
                                        </Button>
                                        <Button
                                            mode="contained"
                                            style={styles.button}
                                            icon="delete"
                                            buttonColor={this.state.confirm ? '#e53935' : undefined}
                                            loading={this.state.busy}
                                            disabled={this.state.busy || this.state.loading || !selected.length}
                                            onPress={this.remove}
                                        >
                                            {deleteLabel}
                                        </Button>
                                    </View>
                                </ThemedModalSurface>
                        </KeyboardAvoidingView>
                </View>
            </Modal>
        );
    }
}

FreeUpSpaceModal.propTypes = {
    show: PropTypes.bool,
    close: PropTypes.func.isRequired,
    loadInventory: PropTypes.func.isRequired,
    freeUpSpace: PropTypes.func.isRequired,
};

export default FreeUpSpaceModal;
