# BimmerVision iD8 TEST

**BV-iD8-017-1** is the first parked diagnostic build for [BimmerVision issue #17](https://github.com/Hexphase/BimmerVision/issues/17). It helps identify when the tile becomes unavailable or other apps lose vehicle data. This is an experimental iDrive 8 test. It has not been verified on a physical BMW head unit.

## Install the app first

1. Stay parked in **P**. Keep the regular iDrive 8 beta and its recorder tool uninstalled. Verify a live value in another vehicle app before installing anything. Connect one writable USB drive with at least 320 MiB free.
2. In MGU Store, open **Sources → Add source** and enter `Hexphase/BimmerVision-iD8-TEST`. Select **Branch → main** and refresh. Install **BV-iD8-017-1** alone. Leave the optional **Sample (x86-64)** tool uninstalled for the first pass.
3. Restart iDrive. Check the same live value before opening the test tile and after every step. If it stops updating, choose **Other apps lost data · Stop** if available, save the report and end the test.

Alternatively, use the [HTTPS catalog](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/catalog.json) or [download the USB ZIP](https://raw.githubusercontent.com/Hexphase/BimmerVision-iD8-TEST/main/install/BV-iD8-017-1-USB.zip). Use one installation method. The ZIP has separate app and Sample folders. See the [full test guide](install/READ-ME-FIRST.txt) and [checksums](install/SHA256SUMS).

## Run one step at a time

| Step | What to check |
| --- | --- |
| 1 · Launch | Photograph the runtime architecture, run ID and log status. Launch starts no vehicle read or video capture. |
| 2 · Vehicle | Request one gear sample. The app waits up to five seconds and disconnects. |
| 3 · Camera support | Look for the AVB bridge software. File visibility alone cannot confirm camera access. |
| 4 · BMW parking view | Open and close the factory view while parked. Return to the app and record what you saw. Stop for a missing image or warning. |
| 5 · USB | Write, sync, read back and remove an 8 MiB test file. Save the first report. |
| 6 · Optional video | Only after the first pass succeeds on Linux x86-64, install **BV-iD8-017-1 Sample (x86-64)**. Recheck the other app, repeat the steps and tap **Record to USB for up to 30 seconds**. |

The Sample tool adds a receiver file with no startup service. Recording uses available camera traffic and never requests a camera mode change. It needs fresh Park data and the same verified drive. Leaving the app, losing Park or losing the stream can interrupt the run. Wait for readback to finish before switching apps or removing USB. Check the other app once more.

## Retrieve evidence

Choose **Save report to USB** and look for `BV-iD8-017-1-report-*.jsonl`. Each event identifies the build and run. The report includes up to 96 recent events across launches. If USB is unavailable, photograph **View log**. Keep recordings and partial clips private. The app uploads nothing.

**If the tile stays grey**, record whether other apps still have data before launch. A launch blocked before JavaScript starts cannot create an app log. Photograph the tile and use **MGU Store → Settings → Save logs** if available. Review logs for personal information before sharing. Include the iDrive software and Store versions, the last working step and whether iDrive restarted.

## Build another test

Use Node.js 20+ and Python 3.9+. Set `issue` and `testVersion` in [trial.json](trial.json). With issue 17, revision 2 produces `BV-iD8-017-2` and Store version `0.17.2`. The package IDs and tile UUIDs stay stable within the issue. A different issue gets a separate identity.

```sh
python3 check/build.py
node --test tests/*.test.js
(cd install && shasum -a 256 -c SHA256SUMS)
```

The build refreshes the branch manifests, HTTPS catalog and offline ZIP. Update the tester links and remove superseded downloads before committing a new revision. Pass a fresh output folder to `python3 check/build.py` to build only the offline and HTTPS files. MGU Store links the app with the SDK already on the head unit. No BMW SDK is distributed here.
