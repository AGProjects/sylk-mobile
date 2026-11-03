import React, { useEffect, useState } from 'react';
import { getModalColors } from '../paperTheme';
import ThemedModalSurface from './ThemedModalSurface';
import {  Platform, Linking } from 'react-native';
import { Modal, View, TouchableWithoutFeedback, Keyboard, KeyboardAvoidingView, ScrollView, StyleSheet } from 'react-native';
import { Text, IconButton, Button, Surface, Portal } from 'react-native-paper';
import QRCode from 'react-native-qrcode-svg';

import PropTypes from 'prop-types';
import Share from 'react-native-share';
import utils from '../utils';
import CallLinksModal from './CallLinksModal';

import containerStyles from '../assets/styles/ContainerStyles';
import styles from '../assets/styles/ContentStyles';

const CallMeMaybeModal = ({ show, close, callUrl, notificationCenter, temporaryCallLinks, callLinks, publicUrl, accountId }) => {

  // Temporary links replace this modal (one Modal at a time); closing them
  // closes both, Call me maybe does not come back.
  const [showLinks, setShowLinks] = useState(false);
  useEffect(() => { if (!show) setShowLinks(false); }, [show]);

  const sipUri = callUrl.split('/').slice(-1)[0];

  const handleClipboardButton = () => {
    utils.copyToClipboard(callUrl);
    notificationCenter().postSystemNotification('Call me', { body: 'Web address copied to the clipboard' });
    close();
  };

  const handleEmailButton = () => {
    const emailMessage = `You can call me using a Web browser at ${callUrl} or a SIP client at ${sipUri} ` +
      'or by using Sylk client freely downloadable from http://sylkserver.com';
    const subject = encodeURIComponent('Call me, maybe?');
    const body = encodeURIComponent(emailMessage);
    const mailtoUrl = `mailto:?subject=${subject}&body=${body}`;

    Linking.openURL(mailtoUrl).catch(err => console.error('Error opening mail app', err));
    close();
  };

  const handleShareButton = () => {
    const options = {
      subject: 'Call me, maybe?',
      message: `You can call me using a Web browser at ${callUrl} or a SIP client at ${sipUri} or by using the freely available Sylk WebRTC client app at http://sylkserver.com`
    };

    Share.open(options)
      .then(() => close())
      .catch(() => close());
  };

	const handleClose = () => {
	  setShowLinks(false);
	  close();           // call parent close
	};

  if (!show) return null;

  if (showLinks) {
    return (
      <CallLinksModal
        show
        close={handleClose}
        accountId={accountId}
        publicUrl={publicUrl}
        callLinks={callLinks}
        notificationCenter={notificationCenter}
      />
    );
  }

   const title= "Call me, maybe?";

  return (
    <Modal
	  style={containerStyles.container}
      visible={show}
      transparent
      animationType="fade"
      onRequestClose={handleClose} // Android back button
      /* iOS-only — without this, RN's Modal defaults to
         supportedOrientations: ['portrait'], which forces the
         underlying app to portrait while the modal is presented.
         Include both landscape variants so the modal inherits
         whichever orientation the user is in. */
      supportedOrientations={['portrait', 'landscape', 'landscape-left', 'landscape-right']}
    >

      {/* Dismiss modal when tapping outside */}
      <TouchableWithoutFeedback onPress={handleClose}>
        <View style={containerStyles.overlay}>
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            keyboardVerticalOffset={Platform.OS === 'ios' ? 60 : 20}
          >
            {/* Prevent taps inside modal from dismissing */}
            <TouchableWithoutFeedback onPress={() => {}}>

   		    <ThemedModalSurface style={containerStyles.modalSurface}>
            {/* Modal content start */}
			  <Text style={containerStyles.title}>{title}</Text>

              <Text style={styles.body}>Others can call you with a SIP client at:</Text>
              <Text style={[styles.link, { color: getModalColors().link }]}>{sipUri}</Text>

              <Text style={styles.body}>or with a Web browser at:</Text>
              <Text style={[styles.link, { color: getModalColors().link }]}>{callUrl}</Text>

              <View style={[styles.chipsContainer, styles.iconContainer]}>
				<QRCode
				  value={callUrl}
				/>
              </View>

              <Text style={styles.body}>Share these addresses with others:</Text>

              <View style={styles.iconContainer}>
                <IconButton size={34} onPress={handleClipboardButton} icon="content-copy" />
                <IconButton size={34} onPress={handleEmailButton} icon="email" />
                <IconButton size={34} onPress={handleShareButton} icon="share-variant" />

              </View>

              {temporaryCallLinks && callLinks ? (
                <View style={{ alignItems: 'center', marginBottom: 12 }}>
                  <Button mode="outlined" icon="link-variant" onPress={() => setShowLinks(true)}>
                    Temporary links
                  </Button>
                </View>
              ) : null}

               {/* Modal content end */}
              </ThemedModalSurface>
            </TouchableWithoutFeedback>
          </KeyboardAvoidingView>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

CallMeMaybeModal.propTypes = {
  show: PropTypes.bool,
  close: PropTypes.func.isRequired,
  callUrl: PropTypes.string,
  notificationCenter: PropTypes.func.isRequired,
  // The server has temporary call links (sylk-config temporaryCallLinks)
  temporaryCallLinks: PropTypes.bool,
  callLinks: PropTypes.func,
  publicUrl: PropTypes.string,
  accountId: PropTypes.string
};

export default CallMeMaybeModal;

