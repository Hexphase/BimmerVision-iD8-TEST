# BimmerVision iD8 TEST

**BV-iD8-017-2** is a single iDrive 8 diagnostic app for [BimmerVision issue #17](https://github.com/Hexphase/BimmerVision/issues/17). It tests which parts of the iDrive 7 app can work on iDrive 8. It adds no background service, recorder or companion tool.

[Parked test guide](install/READ-ME-FIRST.txt) · [USB installer](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/BV-iD8-017-2-USB.zip) · [HTTPS catalog](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/catalog.json) · [Checksums](install/SHA256SUMS)

## Install while parked

1. Back up any recordings you need. Remove the **iDrive 8 Beta**, **Beta Recorder** and any previous **Sample (x86-64)** tool in MGU Store. Follow restart prompts. Check that a live value in another app is updating.
2. Connect one writable USB drive with at least 128 MiB free. In MGU Store, add or refresh `Hexphase/BimmerVision-iD8-TEST` and choose **Branch → main**. Install or update **BV-iD8-017-2** (Store version `0.17.2`). This is the only package. Use one installation method.
3. Verify the exact name under **Installed** before opening the tile. Recheck the other app after installation and between completed steps. If readings disappear, choose **Other apps lost data · Stop** and save the report.

## If the tile stays on Loading

Wait 15 seconds. Photograph the screen and the Installed list. Save MGU Store logs before changing the installation and note the tap time. Check the USB root for `BV-iD8-017-2-*.jsonl`. The old `BimmerVision-iD8-Beta` folder belongs to the regular recorder.

This build explicitly enables screen and entry point loading. It writes an early launch marker, asks iDrive to open the screen before changing the menu, and tries the home screen directly if the entry request fails or times out. **Open accepted** means the request returned. **Screen focused** is a separate signal. A blocked process or inaccessible USB can leave no file. Keep full Store logs private.

## What each step measures

| Step | Evidence |
| --- | --- |
| 1 · Launch | Runtime, USB status, SDK initialization, tile mapping, open request and focus events |
| 2 · Vehicle | One gear sample with a five-second timeout and disconnect |
| 3 · Camera support | Visibility of the AVB bridge library |
| 4 · BMW parking view | Your observation of the factory view while parked |
| 5 · USB | 8 MiB write, sync, readback and cleanup |
| 6 · Optional USB load | Up to 60 MiB of generated data over 30 seconds, followed by readback and cleanup |

The last step tests storage only. The app never switches camera modes or records video. Choose **Save report to USB** for `BV-iD8-017-2-report-*.jsonl` or **View log** to photograph the last events. The app uploads nothing. This build still needs testing on a physical iDrive 8 head unit.

## Build another revision

Set `issue` and `testVersion` in [trial.json](trial.json). Revision 3 for issue 17 produces `BV-iD8-017-3` and Store version `0.17.3`. The app ID and tile UUIDs stay stable for each issue.

Use Node.js 20+ and Python 3.9+ on the development machine.

```sh
python3 check/build.py
node --test tests/*.test.js
(cd install && shasum -a 256 -c SHA256SUMS)
```

The build regenerates the branch manifests, HTTPS catalog and USB kit. Update download links and remove superseded installer files before publishing. Pass a fresh output directory to `python3 check/build.py` to build just the HTTPS and offline files. MGU Store links the app with the head unit’s own SDK.
