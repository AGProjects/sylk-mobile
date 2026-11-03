// First-time camera-start preview for the audio→video view-mode toggle
// inside a conference. Visually identical to the mid-call "Enable your
// camera?" overlay in Call.js (the audio→video upgrade flow): local
// camera preview in the upper portion of the screen + a bottom action
// panel with title "Enable your camera?" + Cancel / Enable camera
// buttons + a camera-flip control over the preview.
//
// Owned by ConferenceBox. No preview tile (see below); the conference's
// video track stays muted while this panel is up and Enable flips it on.

import React from 'react';
import PropTypes from 'prop-types';
import { View, StyleSheet } from 'react-native';
import { Button, Portal, Text as PaperText } from 'react-native-paper';
// No camera preview. A preview needs either a second camera client
// (RNCamera — on Android it disconnects the webrtc Camera2 session, so
// after Enable the capturer was dead) or the call's own track enabled
// while gated at the sender (replaceTrack(null) — before the encoder
// exists that leaves 0 outbound frames after Enable). The track stays
// muted (track.enabled=false) while this panel is up; Enable flips it.


class StartCameraPreviewModal extends React.Component {
    render() {
        const { visible, onStart, onCancel, insets, fromStart, bottomOffset } = this.props;
        // Centred panel over the live conference view (normally the
        // audio view), same look as the 1:1 incoming-call panel in
        // Call.js. Transparent wrapper with pointerEvents box-none so the
        // conference UI underneath stays usable.
        //
        // Wrapped in a Portal so it escapes ConferenceBox's view tree:
        // a raw absolute View was clipped on Android by an ancestor with
        // overflow:hidden (the conference grid container).
        if (!visible) {
            return null;
        }
        const _bottomInset = (insets && insets.bottom) ? insets.bottom : 0;
        // bottomOffset: parent wants the panel just above its bottom
        // action bar (audio view). Otherwise centre it.
        const _anchored = typeof bottomOffset === 'number';
        const _cancelLabel = fromStart ? 'Audio only' : 'View only';
        const _body = fromStart
            ? 'Your camera will be visible to everyone in the conference. Start video now, or stay audio-only and turn it on later.'
            : 'Your camera will be visible to everyone in the conference. Start video to share, or View only to watch without your camera.';
        return (
            <Portal>
            <View
                pointerEvents="box-none"
                style={{
                    ...StyleSheet.absoluteFillObject,
                    justifyContent: _anchored ? 'flex-end' : 'center',
                    alignItems: 'center',
                    paddingHorizontal: 12,
                    paddingBottom: _anchored ? bottomOffset : _bottomInset,
                    zIndex: 9999,
                    elevation: 9999,
                }}
            >
                <View
                    style={{
                        width: '100%',
                        maxWidth: 480,
                        backgroundColor: 'white',
                        borderRadius: 12,
                        paddingTop: 14,
                        paddingBottom: 6,
                        paddingHorizontal: 16,
                        elevation: 8,
                    }}
                    pointerEvents="auto"
                >
                    <PaperText style={{ fontSize: 18, fontWeight: 'bold', marginBottom: 8 }}>
                        Enable your camera?
                    </PaperText>
                    <PaperText style={{ marginBottom: 12 }}>
                        {_body}
                    </PaperText>
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                        <Button onPress={onCancel}>{_cancelLabel}</Button>
                        <Button
                            mode="contained"
                            onPress={onStart}
                            icon="video"
                            style={{ marginLeft: 8 }}
                        >
                            Start video
                        </Button>
                    </View>
                </View>
            </View>
            </Portal>
        );
    }
}

StartCameraPreviewModal.propTypes = {
    visible:      PropTypes.bool.isRequired,
    // Unused since the preview tile was removed; kept so callers don't
    // break.
    localStream:  PropTypes.object,
    // Prompt shown at conference start after accepting a video invite:
    // cancel keeps the audio view ("Audio only") instead of switching to
    // video view with the camera off ("View only").
    fromStart:    PropTypes.bool,
    // Distance from the screen bottom to place the panel's bottom edge
    // (just above the parent's action bar). Omitted → centred.
    bottomOffset: PropTypes.number,
    onStart:      PropTypes.func.isRequired,
    onCancel:     PropTypes.func.isRequired,
};

export default StartCameraPreviewModal;
