# Blink WebRTC - mobile version

Blink WebRTC brings rich, real-time voice, video, and messaging to mobile
devices using SIP.  Fully open source and built on open standards, it
provides end-to-end encryption for voice and video with ZRTP and for
messaging with PGP.

Blink WebRTC uses SylkSuite to translate between WebRTC and SIP.  SylkServer
and SylkPushServer are required if you want to use Blink WebRTC with your
own SIP infrastructure.


## License

Blink WebRTC is licensed under GNU General Public License version 3.  A copy of
the license is available at http://www.fsf.org/licensing/licenses/gpl-3.0.html

Copyright 2019-2026 [AG Projects](https://ag-projects.com)


## Availability

* [Google Play Store](https://play.google.com/store/apps/details?id=com.agprojects.sylk)
* [Apple Store](https://apps.apple.com/us/app/id1489960733)
* [Source code](https://github.com/AGProjects/sylk-mobile)

## Features

* 1-to-1 audio and video calls (Opus, H.264, VP8, VP9)
* Receive audio and video calls from web browsers
* Classic telephony support (G.711 codec, dialplans, DTMF tones)
* Multiparty conferencing for all media
* Rich messaging (remote deletion, editing, replies, reactions)
* File sharing to and from other mobile applications
* End-to-end enryption for all media (zRTP and PGP)
* Location sharing (meet-me, caregiver tracking)
* Screen sharing with remote pointer
* Support for phones and tablets in landscape and portrait modes
* Synchronization between multiple devices (media and contacts)
* History management and data export

## Encryption

* DTLS-SRTP for audio/video by default
* zRTP end-to-end encryption using insertable-streams over WebRTC-SFU
* OpenPGP for messaging and file transfers

## Interoperability

* Interoperable with SIP/RTP end points (audio/video)
* Interoperable with SIP/MSRP end points (file transfers)
* Classic teplephony (G.711, G.722, DTMF, auto-answer)
* Addresbook interoperable with XCAP clients
* Multiparty conferencing interoperable with audio SIP/PSTN bridge
* zRTP interoperability with SIP SIMPLE client SDK


## Credits

### Funding partners

* AG Projects customers
* NGI Assure Fund, https://nlnet.nl/assure
* NGI0 PET Fund, a fund established by NLnet with financial support from the European Commission's Next Generation Internet programme, under the aegis of DG Communications Networks, Content and Technology under grant agreement [No 825310](https://nlnet.nl/project/SylkMobile/)
* NGI eSSIF-Lab program, in collaboration with [Bloqzone](https://bloqzone.com) [ADDING SSI TO INTERNET COMMS USING SYLK SUITE](https://www.ngi.eu/funded_solution/essi_ioc_44/)


### People

* Adrian Georgescu - Project lead
* Tijmen de Mes - API, Conference, Chat and desktop features
* Alexander Blom - Self Sovereign Identity (SSI)
* Saúl Ibarra Corretgé - Inception architect / original idea
* Dan Jenkins - WebRTC and React Native mechanic
* Michiel Leenaars - Liaison with NLnet Foundation


## Running dependencies

Generic SIP server infrastructure is required. For a working
preconfigured example based on OpenSIPS see:

* Sylk Suite Installer from https://github.com/AGProjects/sylk-suite

Sylk Suite consists of:

* SIP/WebRTC application server
* Mobile push notifications server
* Web page for WebRTC enabled browsers
* Mobile client API development SDK
* Desktop client API development SDK

[Home page](https://sylkserver.com)

## Getting Started

### Building dependencies

* NVM from https://heynode.com/tutorial/install-nodejs-locally-nvm/ 
* Using nvm install Node.js version 22 (21 is rejected by some dependencies)
* Yarn (for package management)
  curl -o- -L https://yarnpkg.com/install.sh | bash 
* XCode 16
* Android Studio (or at least the Android SDK)
  Go to Studio settings and install SDK version 36 and command line tools
  export ANDROID_SDK_ROOT=/Users/example/Library/Android/sdk
* Gem (for installing gem files)
* Fastlane (for deploying to testflight/google play store)
  brew update
  brew install ruby
  brew install ios-deploy
  gem install bundler
  gem install fastlane -NV

* Cocoapods (for handling iOS Pods) 
  - Install RVM: curl -L https://get.rvm.io | bash -s stable
  - Add to .bash_profile
    export LANG=en_US.UTF-8
    export LANGUAGE=en_US.UTF-8
    export LC_ALL=en_US.UTF-8

  - sudo gem install concurrent-ruby -v 1.3.4
  - sudo gem install cocoapods


### Linux (Ubuntu) setup for Android

Android Studio is not required; the command line tools are enough.

JDK 17 (required by AGP 8.9) and adb:

```bash
sudo apt install openjdk-17-jdk unzip git adb
```

Node.js 22 via nvm (nvm is not an apt package; Node 21 is rejected by
@react-native-vector-icons):

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
source ~/.bashrc
nvm install 22 && nvm alias default 22
corepack enable        # provides yarn 1.x for yarn.lock
```

Android SDK command line tools: download commandlinetools-linux-*.zip from
https://developer.android.com/studio#command-tools. The tools must live in
cmdline-tools/latest/, otherwise sdkmanager fails with "Could not determine
SDK root":

```bash
mkdir -p ~/Android/Sdk/cmdline-tools && cd ~/Android/Sdk/cmdline-tools
unzip ~/Downloads/commandlinetools-linux-*.zip
mv cmdline-tools latest
```

Add to ~/.bashrc:

```bash
export ANDROID_HOME=$HOME/Android/Sdk
export PATH=$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH
```

Install the SDK components matching android/build.gradle:

```bash
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-36" "build-tools;36.0.0" \
           "ndk;29.0.14206865" "cmake;3.22.1"
```

yarn.lock fetches some dependencies from GitHub over SSH. Without a GitHub
SSH key on the machine this fails with "Host key verification failed", so
rewrite those URLs to HTTPS:

```bash
git config --global url."https://github.com/".insteadOf ssh://git@github.com/
git config --global --add url."https://github.com/".insteadOf git@github.com:
```

Then install the JS dependencies (postinstall applies patches/ through
patch-package):

```bash
cd sylk-mobile
yarn install
```

darcs does not keep the executable bit, so make gradlew executable:

```bash
chmod +x android/gradlew
```

#### Emulator

The emulator ships its own QEMU, so no qemu package is needed, only access
to /dev/kvm (if it is missing, enable VT-x in the BIOS):

```bash
ls -l /dev/kvm
sudo usermod -aG kvm $USER     # then log out and back in
```

Install the emulator and an x86_64 system image (Google APIs, needed for
FCM push), then create a virtual device:

```bash
sdkmanager "emulator" "system-images;android-36;google_apis;x86_64"
avdmanager create avd -n pixel36 -k "system-images;android-36;google_apis;x86_64" -d pixel_7
```

Add to ~/.bashrc:

```bash
export PATH=$ANDROID_HOME/emulator:$PATH
```

Start the emulator and run the app (--active-arch-only builds only the
emulator's ABI instead of all four):

```bash
emulator -avd pixel36 &
yarn react-native run-android --active-arch-only
```

`emulator -accel-check` confirms KVM is in use. Add
`-camera-back webcam0 -camera-front webcam0` to use the laptop camera, or
`-gpu swiftshader_indirect` if the screen stays black. Audio for WebRTC
calls is unreliable in the emulator; test calls on a real device.


### Install

Follow the [Getting Started
guide](https://facebook.github.io/react-native/docs/getting-started) as much
as you can but not everything will be explained.  No install docs will be
listed here for each tool as they'll change, go and check them out yourself.

### Updating the app

Yarn can be a bit of a pain, especially when a git dependency changes.

To be sure you're running the lastest code run:

```bash
rm -rf node_modules
rm -r android/app/build
yarn cache clean
yarn
rm -rf ios/Pods
rm Podfile.lock
rm -r ~/.cocoapods
cd ios; pod setup; pod install; cd ..
```

You might want to bring the project back to a clean repo if you're hitting any issues.

Try it as a dry-run first

```bash
git clean -d -x --dry-run
```

```bash
git clean -d -x -f
```

npm rebuild node-sass

### Running the app

Use `react-native run-ios --help` and `react-native run-android --help` to give you all you need to know. You shouldn't ever have to build from Xcode or Android Studio.

### Running on the iOS Simulator

```bash
open ios/sylk.xcworkspace/
```

### Running on the Android Simulator or device

If you don't have any simulators running, and don't have an android device plugged in (or available to adb) React Native will start up a simulator for you. If you have a device available (doesn't matter if its real or a simulator) this command will output to the device.

```bash
yarn react-native run-android
```

To see the logs of the attached Android device:

adb logcat '*:W'.


### Debugging

Install https://reactnative.dev/docs/debugging#react-developer-tools

Shake the device and touch Debug.

In XCode enable debugger:

Product -> Scheme -> Edit -> Run -> Build Configuration -> Debug


### Running on the iOS Device

Start Metro:

npx react-native start

Find the list of connected devices:

```bash
xcrun xctrace list devices
```

Get the id of the device and run:

```bash
xcodebuild -workspace ios/sylk.xcworkspace -scheme sylk \
-configuration Debug \
-destination 'id=00008120-0018510402A2201E' \
build install
```

Or press Run inside the sylk target in Xcode.

### Running on a specific Android Device

```bash
yarn react-native run-android --deviceId "DeviceId"
```

>   --deviceId [string] builds your app and starts it on a specific device/simulator with the given device id (listed by running "adb devices" on the command line).


### Running without debugging
 
To run the app on your device without tethering it to USB:

On Android:

```bash
yarn react-native run-android --mode=release

``` 
On iOS:

Select menu Product -> Scheme -> Edit scheme andselect for Run Build Configuration = Release

Beware that iOS push tokens are still meant for sandbox unless the app is
released through Apple Store.


### Building the app for deployment

We use `fastlane` for building production versions of the app.

Fastlane can handle all the metadata around your entry into the relevant App Stores and much much more too.

Currently we have two commands - you will need to open Xcode and allow it to sync the deployment key as we allow Xcode to control that rather than do it ourselves. We could add it directly into the project with git-crypt and tell fastlane to use it to make this easier.

```bash
fastlane ios beta
```

```bash
fastlane android beta
```

### Patches

We utilise the [patch-package](https://www.npmjs.com/package/patch-package) module in order to patch the `react-native-callkeep` module instead of maintaining a complete fork. See their README on how to make changes to the patch and how those patches get installed automatically within this project on install of npm modules.

### Update sylkrts.js

yarn add -D AGProjects/sylkrtc.js

