# Android Device Development

This guide covers the Expo development build, which is needed for the trailing-sheet native module and OAuth sign-in. For a first look at the app, Expo Go is faster: see [Try it in Expo Go](../README.md#try-it-in-expo-go) in the README. The repository generates `android/` locally from `app.json`; the native directory is intentionally ignored by Git.

## Phone Preparation

1. On the Android phone, enable Developer options by tapping **Build number** seven times under **Settings > About phone**.
2. Enable **USB debugging** under **Settings > System > Developer options**.
3. Connect the phone over USB and unlock it. **Allow USB debugging?** appears once `adb` is running on the computer; on a computer without the Android tools that is partway through the first build below. Select **Always allow from this computer** when appropriate.

## First Build

On macOS, run:

```bash
vp run android:device:clean
```

The clean script:

- Installs Homebrew JDK 17 and Android command-line tools when missing.
- Accepts Android SDK licenses and installs platform tools (`adb`).
- Shows connected ADB devices and requires an authorized phone.
- Installs locked JavaScript dependencies with `vp install --frozen-lockfile`.
- Regenerates `android/` from Expo app configuration.
- Builds and installs the debug development client without starting Metro. Gradle downloads the Android platform, build tools, and NDK the current Expo SDK compiles against (platform 37, Build Tools 37.0.0, and NDK 27.1 for SDK 58), so the first build takes several minutes longer.

On a computer that has never seen the phone, the first run installs the tools and then stops with `No authorized Android device is available yet`, because the phone only offers the USB debugging prompt once `adb` is running. Accept the prompt and run the command again; the second run skips what is already installed.

Pass the ADB model name when more than one Android device is connected:

```bash
vp run android:device:clean Pixel_9_Pro_XL
```

Set `JAVA_HOME` or `ANDROID_HOME` before running the script to use an existing JDK 17 or Android SDK installation.

## Start Metro

Keep the phone connected and run:

```bash
vp run android:device:start
```

This establishes `adb reverse tcp:8081 tcp:8081`, starts Metro on the computer's localhost interface, and opens Phoenix Mobile on the phone once Metro answers. USB reversal avoids LAN discovery, firewall, and changing Wi-Fi address issues.

Opened by hand, the development build shows its launcher instead. Enter `http://localhost:8081` there and tap **Connect**; the entry it lists under Recently opened is the computer's LAN address from the install, which this Metro does not serve. Stop any other Metro on port 8081 first, such as one left running for iOS.

When multiple phones are connected, pass the desired ADB serial:

```bash
vp run android:device:start DEVICE_SERIAL
```

For an incremental native rebuild after app-config or native dependency changes, run:

```bash
vp run android:device
```

Then restart Metro with `vp run android:device:start`. JavaScript and TypeScript changes normally need only the running Metro process and Fast Refresh.

## Useful Checks

```bash
adb devices -l
adb reverse --list
```

If `adb` is not globally available, the repository scripts still configure it from `ANDROID_HOME`. A device listed as `unauthorized` needs the USB debugging prompt accepted while unlocked. If the prompt does not appear, revoke USB debugging authorizations in Developer options, reconnect the cable, and retry.

The USB reverse only connects the app to Metro. A Phoenix instance running on the development computer still needs the computer's LAN address, such as `192.168.1.20:6006`; the phone's `localhost` does not refer to that Phoenix server.
