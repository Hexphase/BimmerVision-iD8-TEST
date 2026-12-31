# BimmerVision iD8 TEST

Choose the app assigned to your GitHub issue. Both apps run the same parked diagnostics. Each has its own iDrive tile, update history and USB log names. Neither requires a companion tool or background recorder.

| Issue | App to install | Store version | Instructions | Offline installer |
| --- | --- | --- | --- | --- |
| [#17](https://github.com/Hexphase/BimmerVision/issues/17) | **BV-iD8-017-2** | `0.17.2` | [Test guide](install/READ-ME-FIRST.txt) | [USB ZIP](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/BV-iD8-017-2-USB.zip) |
| [#18](https://github.com/Hexphase/BimmerVision/issues/18) | **BV-iD8-018-1** | `0.18.1` | [Test guide](install/BV-iD8-018-1-README.txt) | [USB ZIP](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/BV-iD8-018-1-USB.zip) |

[HTTPS catalog](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/catalog.json) · [Checksums](install/SHA256SUMS)

## Install while parked

1. Back up any recordings you need. Remove the **iDrive 8 Beta**, **Beta Recorder** and any previous **Sample (x86-64)** tool in MGU Store. Follow restart prompts. Check that a live value in another app is updating.
2. Connect one writable USB drive with at least 128 MiB free. In MGU Store, add or refresh `Hexphase/BimmerVision-iD8-TEST` and choose **Branch → main**. Install only the app listed for your issue. Each USB ZIP also contains just the assigned app. Use one installation method.
3. Verify the exact name under **Installed** before opening the tile. Recheck the other app after installation and between completed steps. If readings disappear, choose **Other apps lost data · Stop** and save the report.

## If the tile stays on Loading

Wait 15 seconds. Photograph the screen and the Installed list. Save MGU Store logs before changing the installation and note the tap time. Check the USB root for a `.jsonl` file starting with your full app name. The old `BimmerVision-iD8-Beta` folder belongs to the regular recorder.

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

The last step tests storage only. The app never switches camera modes or records video. Choose **Save report to USB** for a file matching `BV-iD8-017-2-report-*.jsonl` or `BV-iD8-018-1-report-*.jsonl`. Choose **View log** to photograph the last events. The app uploads nothing. This build still needs testing on a physical iDrive 8 head unit.

## Build another revision

Use Node.js 20+ and Python 3.9+ on the development machine. Change only `testVersion` in the selected trial. Each build replaces that issue’s listing and keeps the other tester’s packages intact.

| Issue | Trial file | Build command |
| --- | --- | --- |
| #17 | [trial.json](trial.json) | `python3 check/build.py` |
| #18 | [idrive-018/trial.json](idrive-018/trial.json) | `python3 check/build.py --issue 18` |

For example, revision 2 of #18 produces `BV-iD8-018-2` with the same package ID and entry UUID as `BV-iD8-018-1`. To add another tester, create `idrive-NNN/trial.json` with the numeric issue and an initial `testVersion` of 1. Build with `--issue` and the issue number.

```sh
node --test tests/*.test.js
(cd install && shasum -a 256 -c SHA256SUMS)
```

The build refreshes the selected branch manifest, the shared HTTPS catalog and that tester’s USB kit. Update the links above and remove superseded downloads for the selected tester before publishing. Pass a fresh output directory to the build command to produce an isolated offline kit and HTTPS catalog. MGU Store links the app with the head unit’s own SDK.
