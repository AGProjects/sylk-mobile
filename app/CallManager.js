import events from 'events';
import Logger from '../Logger';
import uuid from 'react-native-uuid';
import { Platform, PermissionsAndroid } from 'react-native';
import utils from './utils';
import { NativeModules } from 'react-native';

const logger = new Logger('CallManager');
import { CONSTANTS as CK_CONSTANTS } from 'react-native-callkeep';
import { RTCAudioSession } from 'react-native-webrtc';

// https://github.com/react-native-webrtc/react-native-callkeep

/*
const CONSTANTS = {
  END_CALL_REASONS: {
    FAILED: 1,
    REMOTE_ENDED: 2,
    UNANSWERED: 3,
    ANSWERED_ELSEWHERE: 4,
    DECLINED_ELSEWHERE: 5,
    MISSED: 6
  }
};
*/

const options = {
    ios: {
        appName: 'Blink',
        maximumCallGroups: 1,
        maximumCallsPerCallGroup: 2,
        supportsVideo: true,
        includesCallsInRecents: true,
        imageName: "Image-1",
        // CXProviderConfiguration.supportedHandleTypes. RNCallKeep
        // defaults this to phone-number ONLY when the key is absent
        // (see getSupportedHandleTypes in RNCallKeep.m), which did not
        // match reality: startOutgoingCall reports SIP addresses too.
        // iOS uses this set to decide whether Blink may be offered for a
        // given handle (the Contacts "Call with..." row, INStartCallIntent
        // resolution), so it has to list every type we actually hand it.
        handleType: ['number', 'email', 'generic'],
        displayCallReachabilityTimeout: 61000
    },
    android: {
        alertTitle: 'Calling account permission',
        alertDescription: 'Please allow Blink inside All calling accounts',
        cancelButton: 'Deny',
        okButton: 'Allow',
        selfManaged: true,
        imageName: 'phone_account_icon',
//        additionalPermissions: [PermissionsAndroid.PERMISSIONS.CAMERA, PermissionsAndroid.PERMISSIONS.RECORD_AUDIO],
        foregroundService: {
          channelId: 'com.agprojects.sylk',
          channelName: 'Foreground service for Sylk',
          notificationTitle: 'Blink is running in the background'
        }
    }
};

export default class CallManager extends events.EventEmitter {
    constructor(RNCallKeep, showInternetAlertPanelFunc, acceptFunc, rejectFunc, hangupFunc, timeoutFunc, conferenceCallFunc, startCallFromCallKeeper, muteFunc, getConnectionFunct, missedCallFunc, changeRouteFunc, respawnConnection, isUnmountedFunc, getDtmfModeFunc, getPstnRulesFunc) {
        //logger.debug('constructor()');
        super();
        this.setMaxListeners(Infinity);

        this._RNCallKeep = RNCallKeep;

        this._calls = new Map();
        this._pushCalls = new Map();
        this._incoming_conferences = new Map();
        // Conference calls that reuse the push/incoming CallKit UUID as their
        // own call id (see acceptCall + startOutgoingCall). For these, CallKit
        // already has an answered incoming call under this UUID, so the
        // outgoing-conference path must NOT startCall() it again — it just
        // marks it active. Eliminates the throwaway placeholder whose teardown
        // deactivated the shared audio session ~60s in and killed conf audio.
        this._reusedPushConferences = new Map();
        this._rejectedCalls = new Map();
        this._acceptedCalls = new Map();
        this._cancelledCalls = new Map();
        this._alertedCalls = new Map();
        this._terminatedCalls = new Map();
        // Outgoing CallKit calls we've already reported as connected via
        // reportConnectedOutgoingCall(). Keyed by callUUID so the connected
        // date is reported to CallKit exactly once per call.
        this._outgoingConnected = new Map();
        this.unmounted = isUnmountedFunc;

        this.webSocketActions = new Map();
        this.pushNotificationsActions = new Map();
        this._timeouts = new Map();

        this.sylkAcceptCall = acceptFunc;
        this.sylkRejectCall = rejectFunc;
        this.sylkHangupCall = hangupFunc;
        this.timeoutCall = timeoutFunc;
        this.logMissedCall = missedCallFunc;
        this.getConnection = getConnectionFunct;
        // Returns the current DTMF transmission mode ('info' | 'rfc4733'
        // | 'inband') from account preferences, so the OS lock-screen
        // keypad (_rnDTMF) sends tones the same way the in-app keypad does.
        // Defaults to 'info' when not supplied.
        this.getDtmfMode = getDtmfModeFunc;
        // Effective PSTN dialing rules (app.js getEffectivePstnRules).
        // Only replacePlus is read, and only to turn the dialed WIRE form
        // back into E.164 for the CallKit handle — see callKitHandle().
        this.getPstnRules = getPstnRulesFunc;
        this.showInternetAlertPanel = showInternetAlertPanelFunc;
        this.changeRoute = changeRouteFunc;
        this.respawnConnection = respawnConnection;

        this.toggleMute = muteFunc;

        this.conferenceCall = conferenceCallFunc;
        this.outgoingMedia = {audio: true, video: true}

        this.startCallFromOutside = startCallFromCallKeeper;

        this._boundRnAccept = this._rnAccept.bind(this);
        this._boundRnEnd = this._rnEnd.bind(this);
        this._boundRnMute = this._rnMute.bind(this);
        this._boundRnActiveAudioCall = this._rnActiveAudioSession.bind(this);
        this._boundRnDeactiveAudioCall = this._rnDeactiveAudioSession.bind(this);
        this._boundRnDTMF = this._rnDTMF.bind(this);
        this._boundRnProviderReset = this._rnProviderReset.bind(this);
        this.boundRnStartAction = this._startedCall.bind(this);
        this.boundRnDisplayIncomingCall = this._displayIncomingCall.bind(this);
        this.boundRnShowIncomingCallUi = this._showIncomingCallUi.bind(this);

		// Safe listener setup in constructor.
		//
		// RNCallKeep's event emitter lives on the native side (process-
		// wide singleton). During Metro Fast Refresh the JS bundle
		// reloads and we construct a brand-new CallManager — but the
		// PREVIOUS instance's listeners are still attached natively
		// because componentWillUnmount / safeRemove doesn't reliably
		// run on a hot reload. After N reloads, every CallKit event
		// (answerCall, endCall, didActivate…) fires N+1 times, and
		// the N stale handlers are bound to N stale CallManager
		// instances whose internal Maps (_calls / _terminatedCalls)
		// are empty. The stale acceptCall path then arms its 30s
		// "did the WS call arrive?" watchdog (acceptCall() else-branch
		// further down in this file), and 30s later the stale
		// instance's _calls is still empty, so it fires
		//     endCall(FAILED) + sylkHangupCall('timeout')
		// — killing an otherwise-healthy live call. In release builds
		// there's no hot reload so the bug never reproduces.
		//
		// Defensive fix: before we add our handlers, remove ALL
		// existing subscribers for these events. RNCallKeep's
		// removeEventListener(eventName) detaches every handler for
		// that event, which is exactly what we want — only the freshly
		// constructed CallManager should be wired up.
		const _ckEvents = [
			'answerCall',
			'endCall',
			'didPerformSetMutedCallAction',
			'didActivateAudioSession',
			'didDeactivateAudioSession',
			'didPerformDTMFAction',
			'didResetProvider',
			'didReceiveStartCallAction',
			'didDisplayIncomingCall',
			'showIncomingCallUi',
			'checkReachability',
		];
		if (this._RNCallKeep && this._RNCallKeep.removeEventListener) {
			_ckEvents.forEach(ev => {
				try { this._RNCallKeep.removeEventListener(ev); } catch (e) { /* listener absent — fine */ }
			});
		}

		if (this._RNCallKeep && this._RNCallKeep.addEventListener) {
			this._RNCallKeep.addEventListener('answerCall', this._boundRnAccept);
			this._RNCallKeep.addEventListener('endCall', this._boundRnEnd);
			this._RNCallKeep.addEventListener('didPerformSetMutedCallAction', this._boundRnMute);
			this._RNCallKeep.addEventListener('didActivateAudioSession', this._boundRnActiveAudioCall);
			this._RNCallKeep.addEventListener('didDeactivateAudioSession', this._boundRnDeactiveAudioCall);
			this._RNCallKeep.addEventListener('didPerformDTMFAction', this._boundRnDTMF);
			this._RNCallKeep.addEventListener('didResetProvider', this._boundRnProviderReset);
			this._RNCallKeep.addEventListener('didReceiveStartCallAction', this.boundRnStartAction);
			this._RNCallKeep.addEventListener('didDisplayIncomingCall', this.boundRnDisplayIncomingCall);
			if (Platform.OS === 'android') {
				this._RNCallKeep.addEventListener('showIncomingCallUi', this.boundRnShowIncomingCallUi);
			}
		}

        this.selfManaged = options.android.selfManaged && Platform.OS === 'android';
        this.setup();
        this._RNCallKeep.canMakeMultipleCalls(false);

        this._RNCallKeep.addEventListener('checkReachability', () => {
            this._RNCallKeep.setReachable();
        });

    }

    async setup() {
        await this._RNCallKeep.setup(options);
        this._RNCallKeep.setAvailable(true);
    }

    isSimulator() {
        // this is broken
        return Platform.OS === 'ios' && !process.env.REACT_NATIVE_DEVICE_REAL;
    }

    get callKeep() {
        return this._RNCallKeep;
    }

    get countCalls() {
        return this._calls.size;
    }

    get countPushCalls() {
        return this._pushCalls.size;
    }

    get waitingCount() {
        return this._timeouts.size;
    }

    get callUUIDS() {
        return Array.from( this._calls.keys() );
    }

    get calls() {
        return [...this._calls.values()];
    }

    setAvailable(available) {
        this.callKeep.setAvailable(available);
    }

    heartbeat() {
        this.callUUIDS.forEach((callUUID) => {
            //utils.timestampedLog('Callkeep: call active', callUUID);
        });
    }

    backToForeground() {
       //utils.timestampedLog('Callkeep: bring app to the FOREGROUND');
       if (Platform.OS === 'android') {
		   this.callKeep.backToForeground();
       }       
    }

    startOutgoingCall(call) {
        let callUUID = call.id;
        let targetUri = call.remoteIdentity.uri;

        if (!this.addWebsocketCall(call)) {
            return;
        }

        const localStreams = call.getLocalStreams();
        let mediaType = 'audio';
        let hasVideo = false;

        if (localStreams.length > 0) {
            const localStream = call.getLocalStreams()[0];
            mediaType = localStream.getVideoTracks().length > 0 ? 'video' : 'audio';
            hasVideo = localStream.getVideoTracks().length > 0 ? true : false;
        }

        if (this._reusedPushConferences.has(callUUID)) {
            // This conference reuses the incoming push UUID, which CallKit
            // already knows as an answered incoming call. Calling startCall()
            // again would request a second (outgoing) call for a UUID that's
            // already live. Just mark the existing call active/connected so
            // CallKit keeps its audio session — no new call, no teardown.
            utils.timestampedLog('Callkeep: reuse incoming push UUID as active conference', callUUID,
                'to', targetUri, '— setCurrentCallActive instead of startCall');
            this.setCurrentCallActive(callUUID);
            return;
        }

        const {handle: _handle, handleType: _handleType} = this.callKitHandle(targetUri);
        utils.timestampedLog('Callkeep: start call', callUUID, 'to', targetUri,
                             'handle=', _handle, 'type=', _handleType);
        this.callKeep.startCall(callUUID, _handle, _handle, _handleType, hasVideo);
    }

    /**
     * What CallKit should be told about `uri`, as {handle, handleType}.
     * One place, because two paths feed CallKit the remote handle and they
     * MUST agree: startCall() at creation and updateDisplay() later — the
     * latter overwrites CXCallUpdate.remoteHandle, so a disagreement means
     * the last writer decides what lands in Recents.
     *
     * Two things happen here:
     *
     *  1. Type. A phone number goes in as 'number' (CXHandleTypePhoneNumber)
     *     with the bare digits; a SIP address stays 'email' with the full
     *     URI. Reporting a PSTN dial as an email handle put the whole SIP
     *     URI in Recents and broke call-back from that entry — the redial
     *     arrives as an INStartCallIntent carrying an email handle, which
     *     iOS will not resolve against the provider's supportedHandleTypes.
     *
     *  2. Form. The URI we are handed is call.remoteIdentity.uri — the WIRE
     *     form, after Call.js applied replaceLeadingZero / replacePlus, e.g.
     *     '0031612345678@sylk.link'. That is right for the SIP proxy and
     *     wrong for Recents, where iOS expects E.164 and matches the entry
     *     against the user's contact cards. pstnWireUriToE164 puts the '+'
     *     back, so Recents shows '+31612345678' and resolves to a name.
     *
     * Conference rooms are excluded from the PSTN branch explicitly:
     * generateSillyName mints all-numeric room ids, and though today's
     * range (100000-999999) never starts with '0' or '+', a room is never a
     * telephone number and must not be classified by digit shape alone.
     */
    callKitHandle(uri) {
        if (typeof uri !== 'string' || !uri) {
            return {handle: uri, handleType: 'generic'};
        }
        const atIdx = uri.indexOf('@');
        const local = atIdx > -1 ? uri.substring(0, atIdx) : uri;
        const domain = atIdx > -1 ? uri.substring(atIdx + 1) : '';
        const isPstn = !utils.isConferenceUri(uri)
                       && !!utils.isPhoneNumber(local);
        if (!isPstn) {
            return {handle: uri, handleType: 'email'};
        }
        let rules = null;
        try {
            rules = this.getPstnRules ? this.getPstnRules() : null;
        } catch (e) {
            // Rules not loaded yet (very early call) — fall back to the
            // plain '00' inverse inside pstnWireUriToE164.
            rules = null;
        }
        return {handle: utils.pstnWireUriToE164(local, rules), handleType: 'number'};
    }

    updateDisplay(callUUID, displayName, uri, options = null) {
        //utils.timestampedLog('Callkeep: update display', displayName, uri);
        this.callKeep.updateDisplay(callUUID, displayName, uri, options);
    }

    // Enable/disable CallKit's native "Video" button on the iOS lock-screen /
    // Dynamic Island panel for an existing call. startCall/displayIncomingCall
    // set hasVideo once at creation — which is often false (the local video
    // track isn't attached yet, or the call later upgraded audio->video),
    // leaving the button grayed for the whole call. Re-reporting the real
    // media state via CXCallUpdate.hasVideo lights it up. iOS-only; on Android
    // Telecom owns the in-call UI and ignores this flag.
    reportHasVideo(callUUID, hasVideo, displayName, uri) {
        if (Platform.OS !== 'ios') {
            return;
        }
        // updateDisplay REPLACES CXCallUpdate.remoteHandle (RNCallKeep.m
        // hardcodes CXHandleTypePhoneNumber there), and this fires twice per
        // outgoing call — on ringing and again on established. Passing
        // call.remoteIdentity.uri straight through therefore undid the
        // handle startCall() had just set and put the raw wire URI back in
        // Recents. Run it through the same callKitHandle() so both writers
        // agree on the E.164 form.
        const {handle} = this.callKitHandle(uri);
        const name = displayName || handle;
        utils.timestampedLog('Callkeep: report hasVideo', hasVideo, 'for', callUUID,
                             'handle=', handle);
        this.callKeep.updateDisplay(callUUID, name, handle, { ios: { hasVideo: !!hasVideo } });
    }

    setCurrentCallActive(callUUID) {
        utils.timestampedLog('Callkeep: active call', callUUID);
        this.callKeep.setCurrentCallActive(callUUID);
        if (Platform.OS === 'android') {
			NativeModules.CallForegroundServiceModule.startService();
        }
        this.backToForeground();
    }

    reportConnectedOutgoingCall(callUUID) {
        // iOS: CallKit does not advance the in-call timer shown in the
        // Dynamic Island / lock screen for an OUTGOING call until the app
        // reports it connected via reportOutgoingCallWithUUID:connectedAtDate:.
        // INCOMING calls get that connected timestamp for free when the
        // CXAnswerCallAction is fulfilled — which is why their timer runs —
        // but an outgoing call has no answer action, so without this report
        // its timer stays frozen at 00:00. Note setCurrentCallActive() is a
        // no-op on iOS in react-native-callkeep (see its index.js), so it
        // never performed this step despite the name.
        if (Platform.OS !== 'ios') {
            return;
        }

        // A conference that reuses an answered incoming-push CallKit UUID is
        // already a connected INCOMING call — its timer runs correctly and it
        // must not be re-reported as an outgoing connection.
        if (this._reusedPushConferences.has(callUUID)) {
            return;
        }

        // Report the connected date exactly once per call. Reporting it again
        // would move the timer's origin and make the elapsed time jump.
        if (this._outgoingConnected.has(callUUID)) {
            return;
        }

        if (!this.callKeep || typeof this.callKeep.reportConnectedOutgoingCallWithUUID !== 'function') {
            return;
        }

        utils.timestampedLog('Callkeep: report outgoing call connected (start Dynamic Island timer)', callUUID);
        this._outgoingConnected.set(callUUID, Date.now());
        this.callKeep.reportConnectedOutgoingCallWithUUID(callUUID);
    }

    endCalls() {
        //utils.timestampedLog('Callkeep: end all calls');
        this.callKeep.endAllCalls();
    }

    endCall(callUUID, reason) {
        if (this.unmounted()) {
            return;
        }

        if (reason) {
            utils.timestampedLog('Callkeep: end [call]', callUUID, 'with reason', reason);
        } else {
            utils.timestampedLog('Callkeep: end [call]', callUUID);
        }

        if (this._pushCalls.has(callUUID)) {
            this._pushCalls.delete(callUUID);
        }

        if (this._rejectedCalls.has(callUUID)) {
        //    return;
        }

        if (this._cancelledCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: CALL', callUUID, 'already cancelled');
            return;
        }

        if (reason === 2) {
            this._cancelledCalls.set(callUUID, Date.now());
        }

        if (reason) {
            this.callKeep.reportEndCallWithUUID(callUUID, reason);
            if (this._timeouts.has(callUUID)) {
                clearTimeout(this._timeouts.get(callUUID));
                this._timeouts.delete(callUUID);
            }
        }
        this.callKeep.endCall(callUUID);

        // terminateCall first so _calls reflects the post-end state
        // before we decide whether to keep the foreground service
        // alive. Without this ordering the stopService() decision
        // below would see the call we just ended still counted in
        // _calls.size and could falsely keep the service running
        // for a single dangling row that's about to be removed.
        this.terminateCall(callUUID);

        // The Android call foreground service backs the audio
        // routing / WebRTC media session for ALL active calls in
        // this app — it's a single shared service started once in
        // setCurrentCallActive() with no reference counting. The
        // previous unconditional stopService() here meant that
        // ending ANY one call tore the service down for every
        // other call still in flight.
        //
        // That hit a real scenario: when an invitee accepts a
        // conference invite, acceptCall() schedules an endCall on
        // the invite's callUUID 60 s later (the "don't hang-up the
        // call now, otherwise iOS will not wake up the app"
        // cleanup) and separately starts the actual conference
        // call under a NEW callUUID. The 60 s cleanup-endCall hit
        // this stopService() path, killed the foreground service,
        // and Android's background-execution restrictions
        // immediately suspended the still-active conference's
        // media — the invitee was kicked from the room ~60 s in.
        //
        // Only stop the service once _calls is empty so the last
        // exiting call is the one that tears it down.
        if (Platform.OS === 'android' && this._calls.size === 0) {
            NativeModules.CallForegroundServiceModule.stopService();
        }
    }

    terminateCall(callUUID) {
        utils.timestampedLog('Callkeep: call terminated', callUUID);

        this._terminatedCalls.set(callUUID, Date.now());

        if (this._calls.has(callUUID)) {
            utils.timestampedLog('Callkeep: removed websocket call', callUUID);
            this._calls.delete(callUUID);
        }

        if (this._pushCalls.has(callUUID)) {
            this._pushCalls.delete(callUUID);
        }

        if (this._reusedPushConferences.has(callUUID)) {
            this._reusedPushConferences.delete(callUUID);
        }

        if (this._outgoingConnected.has(callUUID)) {
            this._outgoingConnected.delete(callUUID);
        }
    }

    _rnActiveAudioSession() {
        // iOS only: CallKit has activated the AVAudioSession. We run WebRTC's
        // audio device module in MANUAL mode (set at boot in app.js), so:
        //   1. audioSessionDidActivate() syncs RTCAudioSession.isActive.
        //   2. setAudioEnabled(true) permits WebRTC to start the VoIP audio
        //      unit. In manual mode this is the ONLY thing that starts it, so
        //      it no longer matters whether the remote audio track arrived
        //      before or after CallKit activation — the prior race that left
        //      push-woken incoming calls silent until a mic toggle is gone.
        if (Platform.OS === 'ios') {
            utils.timestampedLog('Callkeep: activated audio call — RTCAudioSession activate + enable');
            try {
                RTCAudioSession.audioSessionDidActivate();
                RTCAudioSession.setAudioEnabled(true);
            } catch (e) {
                utils.timestampedLog('Callkeep: audioSessionDidActivate failed:', e);
            }
        }
    }

    /**
     * Number of calls that actually OWN media right now.
     *
     * sylkrtc's lifecycle is
     *   incoming|progress -> accepted -> established -> terminated
     * and only 'accepted' / 'established' carry audio. A call that is
     * merely ringing has no audio session to protect, so it must not
     * make us re-activate one — during a call SWAP the old call ends
     * while the new one is still ringing, and re-activating there would
     * fight the deliberate audioManagerStop() that the swap performs
     * (leaving AudioRouteModule._started true, so the new call's
     * audioManagerStart() early-returns and never pins its route).
     */
    get establishedCallCount() {
        let n = 0;
        try {
            this._calls.forEach((c) => {
                const st = c && c.state;
                if (st === 'established' || st === 'accepted') {
                    n += 1;
                }
            });
        } catch (e) {
            return 0;
        }
        return n;
    }

    _rnDeactiveAudioSession() {
        // iOS only: CallKit has deactivated the session (call ended). Stop the
        // audio unit and sync RTCAudioSession state so the next call starts
        // clean.
        if (Platform.OS === 'ios') {
            // Guard: only tear down the shared WebRTC audio unit when NO
            // live call remains. In manual audio mode setAudioEnabled(false)
            // disables the single process-wide RTCAudioSession, so if we
            // honoured every CallKit didDeactivate we would kill audio for a
            // still-active call. This happens on the push→conference flow:
            // the incoming-call CallKit placeholder (tracked in
            // _incoming_conferences, NOT _calls) is ended ~45-60s after the
            // user joins, firing didDeactivate while the real conference call
            // (in _calls) is still established. Skip the disable in that case.
            // Only a call that is 'accepted' / 'established' owns media and
            // therefore needs the session kept alive. Counting merely-ringing
            // calls here would make us re-activate during a call SWAP, where
            // the old call ends while the new one is still ringing — the swap
            // deliberately stops the audio manager so the new call can start
            // clean, and re-activating would leave AudioRouteModule._started
            // true so the new call's start() early-returns and never pins its
            // route. See establishedCallCount.
            const _liveCalls = this.establishedCallCount;
            if (_liveCalls > 0) {
                // Skipping our own teardown is necessary but NOT sufficient.
                // didDeactivateAudioSession is a PROVIDER-level callback with
                // no callUUID, and by the time it reaches JS the OS has
                // already deactivated the one AVAudioSession the surviving
                // call's audio unit runs on. CallKit will not re-fire
                // didActivateAudioSession for a call it already considers
                // connected, and in manual-audio mode nothing else restarts
                // the audio unit — so the call stays up with media flowing
                // and the user hears silence.
                //
                // That is what an ignored second incoming call does: a push
                // arrives during an established call, the user doesn't answer
                // (or answers on another device), CallKit ends call 2 and
                // hands the session back with a deactivate.
                //
                // So repair instead of just returning: re-activate the
                // session natively (AudioRouteModule.reactivate re-pins
                // PlayAndRecord/VoiceChat, does setActive:YES and restores
                // the route the user picked) and re-arm WebRTC's audio unit.
                utils.timestampedLog('Callkeep: audio deactivated by CallKit but',
                    _liveCalls, 'call(s) carrying media — re-activating session');

                const _repair = (tag) => {
                    try {
                        const arm = NativeModules.AudioRouteModule;
                        if (arm && typeof arm.reactivate === 'function') {
                            arm.reactivate();
                        }
                        RTCAudioSession.audioSessionDidActivate();
                        RTCAudioSession.setAudioEnabled(true);
                        utils.timestampedLog('Callkeep: audio session repaired', tag);
                    } catch (e) {
                        utils.timestampedLog('Callkeep: audio session repair failed', tag, e);
                    }
                };

                _repair('(immediate)');

                // CallKit's teardown of the call that just ended can land
                // right after this callback and deactivate a second time.
                // Re-assert once when the dust has settled; the second pass
                // is a cheap no-op if the first one already stuck.
                setTimeout(() => {
                    if (this.establishedCallCount > 0 && !this.unmounted()) {
                        _repair('(re-assert +800ms)');
                    }
                }, 800);
                return;
            }
            utils.timestampedLog('Callkeep: deactivated audio call — RTCAudioSession disable + deactivate');
            try {
                RTCAudioSession.setAudioEnabled(false);
                RTCAudioSession.audioSessionDidDeactivate();
            } catch (e) {
                utils.timestampedLog('Callkeep: audioSessionDidDeactivate failed:', e);
            }
        }
    }

    _rnAccept(data) {
        //utils.timestampedLog('---- Callkeep: accept callback', callUUID);

        if (!data.callUUID) {
            //utils.timestampedLog('---- Callkeep: accept callback failed, no callUUID');
            return;
        }

        let callUUID = data.callUUID.toLowerCase();

        if (this._pushCalls.has(callUUID)) {
            this._pushCalls.delete(callUUID);
        }

        if (this._rejectedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: cannot accept because we already rejected', callUUID);
            //this.endCall(callUUID);
            return;
        }

        this.acceptCall(callUUID);
    }

    _rnEnd(data) {
        if (!data.callUUID) {
            return;
        }

        // this is called both when user touches Reject and when the call ends
        let callUUID = data.callUUID.toLowerCase();
        utils.timestampedLog('---- Callkeep: end [call] back', callUUID);
        if (this._timeouts.has(callUUID)) {
            clearTimeout(this._timeouts.get(callUUID));
            this._timeouts.delete(callUUID);
        }

        if (this._terminatedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: call', callUUID, 'already terminated');
            return;
        }

        if (this._pushCalls.has(callUUID)) {
            this._pushCalls.delete(callUUID);
        }

        let call = this._calls.get(callUUID);

        if (!call && !this._incoming_conferences.has(callUUID)) {
            //utils.timestampedLog('Callkeep: add call', callUUID, 'reject to the waitings list');
            this.webSocketActions.set(callUUID, {action: 'reject'});
            return;
        }

        if (call && call.state === 'incoming') {
            if (!this._acceptedCalls.has(callUUID)) {
                this.rejectCall(callUUID);
            }
        } else {
            if (this._incoming_conferences.has(callUUID)) {
                const conference = this._incoming_conferences.get(callUUID);
                this.logMissedCall(conference.room, callUUID, 'received', [conference.from]);
                this._incoming_conferences.delete(callUUID);
            } else {
                this.sylkHangupCall(callUUID, 'callkeep_hangup_call');
            }
        }
    }

    acceptCall(callUUID, options={}) {
        if (this.unmounted()) {
            return;
        }

        const connection = this.getConnection();

        if (this._acceptedCalls.has(callUUID)) {
            utils.timestampedLog('Callkeep: already accepted call', callUUID, 'on web socket', connection);
            return;
        } else {
            utils.timestampedLog('Callkeep: accept call', callUUID);
			if (Platform.OS === 'ios') {
			  this.callKeep.setReachable();
			}        
		}

        if (this._terminatedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: call', callUUID, 'was already terminated', 'on web socket', connection);
            this.endCall(callUUID);
            return;
        }

        this._acceptedCalls.set(callUUID, Date.now());

        if (this._timeouts.has(callUUID)) {
            clearTimeout(this._timeouts.get(callUUID));
            this._timeouts.delete(callUUID);
        }

        if (this._incoming_conferences.has(callUUID)) {
            let conference = this._incoming_conferences.get(callUUID);

            utils.timestampedLog('Callkeep: accept incoming conference', callUUID);

            // Reuse the incoming push UUID as the conference call's own id.
            //
            // Previously we kept this incoming CallKit call alive and started
            // the conference under a SEPARATE new UUID, then ended this one
            // ~60s later ("don't hang-up now or iOS won't wake the app"). But
            // that left two CallKit calls sharing one audio session: when the
            // placeholder was ended, CallKit deactivated the shared
            // AVAudioSession out from under the still-live conference and the
            // audio went dead ~60s in (a JS-side guard in
            // _rnDeactiveAudioSession can't stop CallKit's OS-level deactivate).
            //
            // Instead, make the outgoing conference call BE this already-
            // answered CallKit call by passing callUUID straight through to
            // joinConference (Conference.js uses it as the sylkrtc call id).
            // One CallKit call, nothing to tear down, no session cycle.
            this._reusedPushConferences.set(callUUID, Date.now());
            utils.timestampedLog('Callkeep: REUSE push UUID', callUUID,
                'as outgoing conference to', conference.room,
                '(no placeholder, no 60s endCall)');

            this.backToForeground();

            // Invitees always join in audio mode. The invite payload
            // may have advertised video (originator started a video
            // conference and the push carries `media-type=video`),
            // but the design here is that EACH PARTICIPANT picks
            // their own mode at entry — joining a room someone else
            // labelled "video" doesn't obligate the invitee to
            // broadcast their camera. They land in audio view, see
            // their thumbnail with the camera disabled, and can
            // manually enable the camera (PIP mute toggle) and
            // switch to video view (kebab) if and when they want
            // to. Camera permission is still acquired upstream so
            // the switch is a single tap with no permission round-
            // trip mid-call.
            //
            // Wire-level: callKeepStartConference always negotiates
            // video regardless (see Conference.js's joinConference
            // options + app.js's callKeepStartConference) so the
            // m=video transceiver is present and "enable my camera"
            // is a track.enabled flip rather than a renegotiation.
            // acceptedInvite: the user already pressed Accept, so
            // Conference.js must show the conference UI immediately
            // instead of the "audio conference connecting" path that
            // keeps the chat/ready screen up until established.
            //
            // options.video is NOT a user choice: the Android
            // notification / IncomingCallActivity have a single Accept
            // whose action follows the invite's media-type (video
            // invite → ACTION_ACCEPT_VIDEO). So always join audio, and
            // when the invite was video set promptCamera — ConferenceBox
            // then offers the "Enable your camera?" preview as soon as
            // the conference is up.
            // Prefer the invite's own media (set from the push / websocket
            // invite on both platforms); options.video only exists on the
            // Android accept path — iOS CallKit calls acceptCall(callUUID)
            // with no options.
            const inviteWasVideo = !!((conference.outgoingMedia && conference.outgoingMedia.video === true)
                || (options && options.video === true));
            utils.timestampedLog('Callkeep: invitee joins conference', callUUID, 'in audio',
                inviteWasVideo ? '(video invite — will prompt for camera)' : '');
            const inviteeMedia = Object.assign({}, this.outgoingMedia, {audio: true, video: false, callUUID: callUUID,
                acceptedInvite: true, promptCamera: inviteWasVideo});

            //utils.timestampedLog('Callkeep: will start conference to', conference.room);
            this.conferenceCall(conference.room, inviteeMedia);
            this._incoming_conferences.delete(callUUID);

        } else if (this._calls.has(callUUID)) {
            this.backToForeground();
            this.sylkAcceptCall(callUUID, options);

        } else {
            this.backToForeground();
            utils.timestampedLog('Callkeep: add call', callUUID, 'accept to the waitings list');
            // We accepted the call before it arrived on web socket
            this.respawnConnection();
            this.webSocketActions.set(callUUID, {action: 'accept', options: options});
            //utils.timestampedLog('Callkeep: check over 30 seconds if call', callUUID, 'arrived over web socket');

            setTimeout(() => {
                const connection = this.getConnection();
                //utils.timestampedLog('Callkeep: current calls:', this.callUUIDS);

                if (!this._calls.has(callUUID) && !this._terminatedCalls.has(callUUID)) {
                    //utils.timestampedLog('Callkeep: call', callUUID, 'did not arrive on web socket', connection);
                    this.webSocketActions.delete(callUUID);
                    this.endCall(callUUID, CK_CONSTANTS.END_CALL_REASONS.FAILED);
                    this.sylkHangupCall(callUUID, 'timeout');
                } else {
                    //utils.timestampedLog('Callkeep: call', callUUID, 'did arrive on web socket', connection);
                }
            }, 30000);
        }
    }

    rejectCall(callUUID) {
        if (this.unmounted()) {
            return;
        }

        const connection = this.getConnection();
        if (this._rejectedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: already rejected call', callUUID, 'on web socket', connection);
            //this.endCall(callUUID);
            return;
        }

        //utils.timestampedLog('Callkeep: reject call', callUUID, 'on web socket', connection);

        this._rejectedCalls.set(callUUID, Date.now());

        if (this._timeouts.has(callUUID)) {
            clearTimeout(this._timeouts.get(callUUID));
            this._timeouts.delete(callUUID);
        }

        this.callKeep.rejectCall(callUUID);

        if (this._incoming_conferences.has(callUUID)) {
            //utils.timestampedLog('Callkeep: reject conference invite', callUUID);
            let room = this._incoming_conferences.get(callUUID);
            this._incoming_conferences.delete(callUUID);

        } else if (this._calls.has(callUUID)) {
            let call = this._calls.get(callUUID);
            if (call.state === 'incoming') {
                this.sylkRejectCall(callUUID, 'user_reject_call');
            } else {
                // how can we end up here for a rejected call?
                this.sylkHangupCall(callUUID, 'user_reject_call');
            }
        } else {
            // We rejected the call before it arrived on web socket
            // from iOS push notifications
            //utils.timestampedLog('Callkeep: add call', callUUID, 'reject to the waitings list');
            this.webSocketActions.set(callUUID, {action: 'reject'});
            //utils.timestampedLog('Callkeep: check over 20 seconds if call', callUUID, 'arrived on web socket');

            setTimeout(() => {
                if (!this._calls.has(callUUID)) {
                    //utils.timestampedLog('Callkeep: call', callUUID, 'did not arrive on web socket');
                    this.webSocketActions.delete(callUUID);
                    this.endCall(callUUID);
                }
            }, 20000);
        }

        //this.endCall(callUUID);
    }

    setMutedCall(callUUID, mute=false) {
        //utils.timestampedLog('Callkeep: set call', callUUID, 'muted =', mute);

        if (this._calls.has(callUUID)) {
            this.callKeep.setMutedCall(callUUID, mute);
            let call = this._calls.get(callUUID);
            const localStream = call.getLocalStreams()[0];

            if (mute) {
                //utils.timestampedLog('Callkeep: local stream audio track disabled');
            } else {
                //utils.timestampedLog('Callkeep: local stream audio track enabled');
            }
            localStream.getAudioTracks()[0].enabled = !mute;
        }
    }

    _rnMute(data) {
        if (!data.callUUID) {
            return;
        }

        let callUUID = data.callUUID.toLowerCase();
        //utils.timestampedLog('Callkeep: mute ' + data.muted + ' for call', callUUID);
        this.toggleMute(callUUID, data.muted);
    }

    _rnDTMF(data) {
        if (!data.callUUID) {
            return;
        }

        let callUUID = data.callUUID.toLowerCase();
        const mode = (this.getDtmfMode && this.getDtmfMode()) || 'info';
        utils.timestampedLog('[DTMF/CallManager] _rnDTMF callUUID=' + callUUID
            + ' digits=' + data.digits
            + ' mode=' + mode
            + ' has=' + this._calls.has(callUUID));
        if (this._calls.has(callUUID)) {
            // The OS lock-screen keypad used to go straight to raw RFC 4733 RTP
            // DTMF (call.sendDtmf), ignoring the user's configured transmission
            // mode. With the default mode 'info' (SIP INFO — the reliable path
            // for Asterisk/PSTN/IVR), those taps silently did nothing at the far
            // end. Route through the same mode-aware sender as the in-app keypad
            // so the native keypad honours info / rfc4733 / inband identically.
            utils.timestampedLog('[DTMF/CallManager] forwarding OS-keypad digits via mode', mode);
            this.sendDTMF(callUUID, data.digits, mode);
        }
    }

    /**
     * Send DTMF for an active call. `mode` selects how the digits hit
     * the wire:
     *   'rfc4733' — out-of-band telephone-event RTP via libwebrtc's
     *               DtmfSender. The default; works for SIP-aware
     *               peers (e.g. SIP-Simple SDK).
     *   'inband'  — actual DTMF audio tones mixed into the captured
     *               PCMU stream by the native DtmfInbandMixer. Mic is
     *               briefly muted for the tone. Best for Asterisk +
     *               PSTN, where libwebrtc 124's RFC 4733 emission
     *               isn't reliably decoded.
     * Mode comes from device preferences (PreferencesModal → DTMF).
     */
    /**
     * Send DTMF for an active call. `mode` selects how the digits hit
     * the wire:
     *   'rfc4733' — out-of-band telephone-event RTP via libwebrtc's
     *               DtmfSender. Default. Works for SIP-aware peers
     *               (e.g. SIP-Simple SDK).
     *   'info'    — SIP INFO inside the call dialog. Server-side
     *               (sylkserver) forwards a session-dtmf-info
     *               websocket request to Janus's SIP plugin
     *               dtmf_info command. Best for Asterisk + PSTN.
     *   'inband'  — DTMF audio tones mixed into PCMU stream. Not
     *               available on libwebrtc M124 — falls back to
     *               rfc4733 per digit. (M132+ build pending.)
     * Mode comes from device preferences (PreferencesModal → DTMF).
     */
    sendDTMF(callUUID, digits, mode) {
        const _mode = mode || 'rfc4733';
        utils.timestampedLog('[DTMF/CallManager] sendDTMF called callUUID=' + callUUID
            + ' digits=' + digits
            + ' mode=' + _mode
            + ' has=' + this._calls.has(callUUID));
        let call = this._calls.get(callUUID);
        if (!call) {
            utils.timestampedLog('[DTMF/CallManager] no call in this._calls for ' + callUUID);
            return;
        }

        if (_mode === 'info') {
            // SIP INFO path — dispatched by sylkrtc, forwarded by
            // sylkserver to Janus's SIP plugin which emits an in-
            // dialog SIP INFO with `application/dtmf-relay`. No RTP
            // touched; works against Asterisk + PSTN reliably.
            // Server-side handler (session-dtmf-info) is required —
            // see Call.sendDtmfInfo's javadoc for the spec.
            //
            // If sendDtmfInfo returns false (call not in media-
            // flowing state, sylkrtc method missing in older
            // versions, etc.), fall back to RFC 4733 per digit so
            // the user's tap doesn't silently disappear.
            if (typeof call.sendDtmfInfo !== 'function') {
                utils.timestampedLog('[DTMF/CallManager] sendDtmfInfo not on Call — '
                    + 'sylkrtc missing the patch? Falling back to rfc4733.');
                const ok = call.sendDtmf(digits);
                utils.timestampedLog('[DTMF/CallManager] sylkrtc.sendDtmf (fallback) returned ' + ok);
                return;
            }
            const TONE_MS = 200;
            for (let i = 0; i < digits.length; i++) {
                const ch = digits.charAt(i);
                const ok = call.sendDtmfInfo(ch, TONE_MS);
                utils.timestampedLog('[DTMF/CallManager] info ' + ch + ' -> ' + ok);
                if (!ok) {
                    utils.timestampedLog('[DTMF/CallManager] info returned false for '
                        + ch + ' — falling back to rfc4733');
                    const r = call.sendDtmf(ch);
                    utils.timestampedLog('[DTMF/CallManager] rfc4733 fallback ' + ch + ' -> ' + r);
                }
            }
            return;
        }

        if (_mode === 'inband') {
            // Inband path. The bridge method writes DTMF audio
            // samples into the live mic buffer for `duration` ms.
            // No RFC 4733 packets are emitted; Asterisk picks up
            // the tones via its inband detector when configured
            // with dtmfmode=auto / inband.
            const { NativeModules } = require('react-native');
            const mod = NativeModules && NativeModules.WebRTCModule;
            if (!mod || typeof mod.playInbandDtmf !== 'function') {
                utils.timestampedLog('[DTMF/CallManager] inband bridge MISSING — '
                    + 'falling back to rfc4733. Rebuild react-native-webrtc.');
                const ok = call.sendDtmf(digits);
                utils.timestampedLog('[DTMF/CallManager] sylkrtc.sendDtmf (fallback) returned ' + ok);
                return;
            }
            // 200 ms tone, matching the RFC 4733 default we settled on.
            // Length / spacing aren't user-tunable yet; if the field
            // wants to add a "fast / standard / slow" preset we'd
            // route it through here.
            const TONE_MS = 200;
            // Inband is currently a no-op on libwebrtc M124 (the
            // AudioRecordDataCallback hook landed in M132+). We
            // detect that on the FIRST digit's resolution: if the
            // native side resolves `false`, we synchronously fall
            // back to RFC 4733 for ALL the queued digits, including
            // the one that failed. Subsequent presses in this same
            // call will keep coming through here as 'inband' until
            // the user changes the Preferences setting; the
            // fallback fires per-press, which is fine.
            const tryDigit = (ch) => {
                mod.playInbandDtmf(ch, TONE_MS).then((ok) => {
                    utils.timestampedLog('[DTMF/CallManager] inband ' + ch + ' -> ' + ok);
                    if (!ok) {
                        utils.timestampedLog('[DTMF/CallManager] inband returned false — '
                            + 'falling back to RFC 4733 for digit ' + ch);
                        const r = call.sendDtmf(ch);
                        utils.timestampedLog('[DTMF/CallManager] rfc4733 fallback ' + ch + ' -> ' + r);
                    }
                }).catch((e) => {
                    utils.timestampedLog('[DTMF/CallManager] inband error for ' + ch
                        + ': ' + (e && e.message) + ' — falling back to RFC 4733');
                    const r = call.sendDtmf(ch);
                    utils.timestampedLog('[DTMF/CallManager] rfc4733 fallback ' + ch + ' -> ' + r);
                });
            };
            for (let i = 0; i < digits.length; i++) {
                tryDigit(digits.charAt(i));
            }
            return;
        }

        // rfc4733 (default)
        utils.timestampedLog('[DTMF/CallManager] forwarding in-app digits to sylkrtc.sendDtmf');
        const ok = call.sendDtmf(digits);
        utils.timestampedLog('[DTMF/CallManager] sylkrtc.sendDtmf returned ' + ok);
    }

    _rnProviderReset() {
        //utils.timestampedLog('Callkeep: got a provider reset, clearing down all calls');
        this._calls.forEach((call) => {
            call.terminate();
        });
    }

    addWebsocketCall(call) {
        if (this.unmounted()) {
            return false;
        }

        const connection = this.getConnection();
        if (this._calls.has(call.id)) {
            return false;
        }

        //utils.timestampedLog('Callkeep: added websocket call', call.id, 'for web socket', connection);
        this._calls.set(call.id, call);
        return true;
    }

    incomingCallFromPush(callUUID, from, displayName, mediaType, force=false, skipNativePanel=false) {
        utils.timestampedLog('Callkeep: incoming', mediaType, 'push call', callUUID, 'from', from);
        if (this.unmounted()) {
            return;
        }
        const hasVideo = mediaType === 'video' ? true : false;

        if (this._pushCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: push call already handled', callUUID);
            return;
        }

        this._pushCalls.set(callUUID, true);

        if (this._rejectedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: call already rejected', callUUID);
            this.endCall(callUUID, CK_CONSTANTS.END_CALL_REASONS.UNANSWERED);
            return;
        }

        if (this._acceptedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: call already accepted', callUUID);
            return;
        }

        // if user does not decide anything this will be handled later
        this._timeouts.set(callUUID, setTimeout(() => {
            //utils.timestampedLog('Callkeep: incoming call', callUUID, 'timeout');
            let reason = this.webSocketActions.has(callUUID) ? CK_CONSTANTS.END_CALL_REASONS.FAILED : CK_CONSTANTS.END_CALL_REASONS.UNANSWERED;

            if (!this._terminatedCalls.has(callUUID) && !this._calls.has(callUUID)) {
                const connection = this.getConnection();
                //utils.timestampedLog('Callkeep: call', callUUID, 'did not arive on web socket', connection);
                reason = CK_CONSTANTS.END_CALL_REASONS.FAILED;
            } else if (this._calls.has(callUUID)) {
                //utils.timestampedLog('Callkeep: user did not accept or reject', callUUID);
            }
            this.endCall(callUUID, reason);
            this._timeouts.delete(callUUID);
        }, 45000));

        if (Platform.OS === 'ios') {
            this.showAlertPanel(callUUID, from, displayName, hasVideo);
        } else {
            if (this._calls.has(callUUID) || force) {
                // on Android display alert panel only after websocket call arrives
                // force is required when Android is locked, if we do not bring up the panel, the app will not wake up
                if (!skipNativePanel || force) {
                    this.showAlertPanel(callUUID, from, displayName, hasVideo);
                } else {
                    //utils.timestampedLog('Callkeep: call', callUUID, 'skipped display of native panel');
                }
            } else {
                //utils.timestampedLog('Callkeep: waiting for call', callUUID, 'on web socket');
                this.showAlertPanel(callUUID, from, displayName, hasVideo);
            }
        }
    }

    incomingCallFromWebSocket(call, accept=false, skipNativePanel=false) {
        if (this.unmounted()) {
            return;
        }
        const connection = this.getConnection();

        this.addWebsocketCall(call);

        //utils.timestampedLog('Callkeep: incoming call', call.id, 'on web socket', connection);

        // if the call came via push and was already accepted or rejected
        if (this.webSocketActions.has(call.id)) {
            let actionObject = this.webSocketActions.get(call.id);
            //utils.timestampedLog('Callkeep: execute action decided earlier', actionObject.action);

            if (actionObject.action === 'accept') {
                this.sylkAcceptCall(call.id, actionObject.options);
            } else {
                this.sylkRejectCall(call.id);
            }

            this.webSocketActions.delete(call.id);

        } else {
            if (accept) {
                this.acceptCall(call.id);
            } else {
                // skipNativePanel was accepted as a parameter here but never
                // read — the iOS CallKit panel went up unconditionally, so
                // the only way a caller could ever have been silenced on the
                // websocket path was to reject the call outright, which
                // cancels it on the user's OTHER devices too.
                //
                // app.js now sets it when a system Focus is active and the
                // caller carries no bypassdnd tag. Withholding the panel is
                // the whole suppression: the sylkrtc session stays untouched,
                // so the call keeps ringing on the iPad / desktop and the
                // caller hears normal ringback until it times out or someone
                // picks up.
                if (Platform.OS === 'ios') {
                    if (skipNativePanel) {
                        utils.timestampedLog('Callkeep: withholding CallKit panel for', call.id,
                            '— silenced on this device, call left live for others');
                    } else {
                        this.showAlertPanelforCall(call);
                    }
                }
            }
        }

        // Emit event.
        this._emitSessionsChange(true);
    }

    handleConference(callUUID, room, from_uri, displayName, outgoingMedia, origin) {
        if (this.unmounted()) {
            return;
        }

        utils.timestampedLog('CallKeep: handle conference', callUUID, room, outgoingMedia);

        if (this._incoming_conferences.has(callUUID)) {
            let existingConferenceRequest = this._incoming_conferences.get(callUUID);
			if (origin == 'push') {
			    utils.timestampedLog('CallKeep: update outgoing media');
				existingConferenceRequest =  {room: room, from: from_uri, outgoingMedia: outgoingMedia};
				this.outgoingMedia = outgoingMedia;
			}

        } else {
            const newConferenceRequest = {room: room, from: from_uri, outgoingMedia: outgoingMedia};
			this._incoming_conferences.set(callUUID, newConferenceRequest);
        }

		let els = room.split('@');
        //room = els[0];

		displayName = 'Conference room ' + room;        
		utils.timestampedLog('outgoingMedia set to', outgoingMedia);

        this.showAlertPanel(callUUID, room, displayName, outgoingMedia.video);

        // A conference invite can arrive twice for the same callUUID — once
        // over the websocket and once via push (see metro logs: two
        // "handle conference" lines ~2s apart). Without clearing the prior
        // timer here, the second handleConference() overwrites the map entry
        // and leaks the first timer; acceptCall() then only clears the
        // surviving (second) entry, so the orphaned first timer fires 45s
        // later and endCall()s the placeholder out from under a live
        // conference. Clear any existing timer before arming a new one.
        if (this._timeouts.has(callUUID)) {
            utils.timestampedLog('CallKeep: duplicate conference invite for', callUUID,
                '— clearing previous answer timer to avoid leak');
            clearTimeout(this._timeouts.get(callUUID));
            this._timeouts.delete(callUUID);
        }

        this._timeouts.set(callUUID, setTimeout(() => {
            //utils.timestampedLog('Callkeep: conference timeout', callUUID);
            this.timeoutCall(callUUID, from_uri);
            this.endCall(callUUID, CK_CONSTANTS.END_CALL_REASONS.MISSED);
            this._timeouts.delete(callUUID);
        }, 45000));

        this._emitSessionsChange(true);
    }

    showAlertPanelforCall(call, force=false) {
        const hasVideo = call.mediaTypes && call.mediaTypes.video;
        this.showAlertPanel(call.id, call.remoteIdentity.uri, call.remoteIdentity.displayName, hasVideo);
    }

    showAlertPanel(callUUID, from, displayName, hasVideo=false) {
        if (this.unmounted()) {
            return;
        }

		if (Platform.OS === 'android') {
		    //console.log('skip alert panel on android');
			return;
		}

        if (this._alertedCalls.has(callUUID)) {
            //utils.timestampedLog('Callkeep: call', callUUID, 'was already alerted');
            return;
        }

        let panelFrom = from;
        let callerType = 'number';
        // DTMF is supported on every call. react-native-callkeep 4.3.16
        // already defaults CallKit's supportsDTMF to true (the flat
        // options below aren't read for displayIncomingCall — it wants
        // options.ios.*), so the native keypad button is enabled
        // regardless. Setting it true here makes the intent explicit and
        // keeps the button enabled if that plumbing is ever fixed/upgraded.
        let supportsDTMF = true;
        const username = from.split('@')[0];
        const isPhoneNumber = username.match(/^(\+|0)(\d+)$/);
        if (isPhoneNumber) {
            panelFrom = username;
        } else {
            callerType = 'email';
            if (utils.isAnonymous(from)) {
                // Never surface the scary "<uuid>@guest.<host>" URI in the
                // native call panel. Prefer the caller-presented display
                // name; otherwise substitute "Unknown contact".
                const _presented = (displayName && !utils.isAnonymous(displayName)
                    && displayName !== from) ? displayName : null;
                panelFrom = _presented || 'Unknown contact';
                displayName = panelFrom;
            } else {
                panelFrom = from;
            }
        }

        this._alertedCalls.set(callUUID, Date.now());

        const options = {supportsHolding: false,
                         supportsGrouping: false,
                         supportsUngrouping: false,
                         supportsDTMF: supportsDTMF}

        utils.timestampedLog('Callkeep: displayIncomingCall for', callUUID, 'from', from, '(', displayName, ')');
        this.callKeep.displayIncomingCall(callUUID, panelFrom, displayName, callerType, hasVideo, options);
    }

   _startedCall(data) {
        // Two very different things arrive on this one event.
        //
        //  * WITH callUUID — the echo of a call WE started. iOS fires
        //    provider:performStartCallAction: right after our own
        //    startCall() (RNCallKeep.m sends {callUUID, handle}), and
        //    Android always carries EXTRA_CALL_UUID. The _calls check
        //    below swallows those, which is the whole point of it.
        //
        //  * WITHOUT callUUID — the OS is asking US to place a call the
        //    user picked outside the app: an INStartCallIntent from a
        //    Contacts card ("Call with Blink"), from Recents, or from
        //    Siri. RNCallKeep's application:continueUserActivity: sends
        //    only {handle, video} — no UUID to send, since no call exists
        //    yet. The old `if (!data.callUUID) return;` therefore dropped
        //    every one of them on the floor: the native side logged
        //    'RNCallKeepDidReceiveStartCallAction, hasListeners : YES'
        //    and nothing whatsoever happened in JS.
        if (!data.callUUID) {
            // Scrub the handle HERE, at the boundary, not downstream. iOS
            // hands us the contact card's own spelling — '+31 6 41 37 29 60'
            // — and every consumer past this point (URI field, contact
            // matching, the SIP request-URI) needs it collapsed. Cleaning it
            // once on the way in means no later path can be handed the
            // spaced form and forget to deal with it.
            const _handle = utils.cleanDialHandle(data.handle);
            utils.timestampedLog('Callkeep: OS asked us to call', _handle,
                                 '(raw:', data.handle + ')',
                                 'video=', !!data.video);
            this.startCallFromOutside({...data, handle: _handle});
            return;
        }

        let callUUID = data.callUUID.toLowerCase();
        //utils.timestampedLog("Callkeep: STARTED NATIVE CALL", callUUID);
        if (!this._calls.has(callUUID)) {
            // call has started from OS native dialer
            this.startCallFromOutside(data);
        }
    }

    _displayIncomingCall(data) {
        //utils.timestampedLog('Callkeep: Incoming alert panel displayed');
    }

    _showIncomingCallUi(data) {
        if (this._calls.has(data.callUUID)) {
            console.log('Callkeep: show incoming call UI', data.callUUID);
            let call = this._calls.get(data.callUUID);
            this.showInternetAlertPanel(call, 'callkeep');
        }
    }

    _emitSessionsChange(countChanged) {
        this.emit('sessionschange', countChanged);
    }

	// Safe destroy()
	destroy() {
		if (!this._RNCallKeep || !this._RNCallKeep.removeEventListener) return;
	
		const safeRemove = (event, handler) => {
			try {
				if (handler) this._RNCallKeep.removeEventListener(event, handler);
			} catch (e) {
				//console.warn('Failed to remove RNCallKeep listener', event, e);
			}
		};
	
		safeRemove('answerCall', this._boundRnAccept);
		safeRemove('endCall', this._boundRnEnd);
		safeRemove('didPerformSetMutedCallAction', this._boundRnMute);
		safeRemove('didActivateAudioSession', this._boundRnActiveAudioCall);
		safeRemove('didDeactivateAudioSession', this._boundRnDeactiveAudioCall);
		safeRemove('didPerformDTMFAction', this._boundRnDTMF);
		safeRemove('didResetProvider', this._boundRnProviderReset);
		safeRemove('didReceiveStartCallAction', this.boundRnStartAction);
		safeRemove('didDisplayIncomingCall', this.boundRnDisplayIncomingCall);
		if (Platform.OS === 'android') {
			safeRemove('showIncomingCallUi', this.boundRnShowIncomingCallUi);
		}
	}
}
