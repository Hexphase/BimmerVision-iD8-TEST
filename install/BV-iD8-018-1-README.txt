BV-iD8-018-1 · BimmerVision iD8 TEST
Standalone parked diagnostic · iDrive 8 · no video capture

Start with a clean test

1. Park, select P and stay parked. Finish any saves and back up footage
   you want to keep before removing old software.
2. In MGU Store, remove the regular BimmerVision iDrive 8 Beta and its
   Beta Recorder if installed. Remove the old Sample (x86-64) tool if
   present. The test app cannot uninstall other packages for you.
   Follow restart prompts. Leave the regular beta and recorder off.
3. Check a live value in another app. If it does not update, stop here.
   Connect one writable USB drive with at least 128 MiB free.

Install one app

In MGU Store, open Sources → Add source and enter
Hexphase/BimmerVision-iD8-TEST
Choose Branch → main and refresh. If already added, refresh that source.
Install or update BV-iD8-018-1. Check the Installed list for this exact name.
There is no second component. Restart iDrive if prompted.

For offline installation instead, unzip BV-iD8-018-1-USB.zip. Copy
mgu-repo/bv-id8-018 into mgu-repo at the USB root. Leave other folders
intact. Look for mgu-repo/bv-id8-018/catalog.json. Select the USB
source in MGU Store. Use only one source for this test.

Check that the other app still reads data before launching the test.
If readings stop at any point, stop the test. If the menu is available,
choose Other apps lost data · Stop, then Save report to USB.

Open only BV-iD8-018-1

The first screen should show the test name, runtime and log status.
The app attempts to save BV-iD8-018-1-*.jsonl at the USB root as soon
as its code runs. The BimmerVision-iD8-Beta folder belongs to the old
recorder. This test never writes there.

If the tile stays grey or stuck on Loading, wait 15 seconds and photograph
the screen and MGU Store's Installed list. Save the Store logs immediately,
before uninstalling or switching versions. Record the approximate tap time.
Check the USB root for a partial launch log. A process that never starts
cannot write one. USB access may also be restricted even when the Store
can read the drive. Do not install a recorder to get logs.

Continue only if the menu opens

Recheck the same live value in the other app after each completed step.
Wait until a read or write finishes before switching apps. Stop if a warning
appears. A restart may offer Resume for a previous manual step. It never
restarts a vehicle read or a USB write on its own.

1. Photograph Launch OK and the line showing the runtime and log status.
2. Read vehicle data once waits up to five seconds for one gear signal
   and then disconnects. A timeout means no sample was received.
3. Check camera support looks for the AVB bridge file. A hidden file is
   inconclusive. This check never activates a camera.
4. Start BMW parking view check, then open BMW's own parking view in P.
   Close it, return here and select what you saw. Stop for a warning
   or missing image.
5. Write and verify 8 MiB on USB checks a temporary file and removes it.
6. Optional · Test USB for 30 seconds writes up to 60 MiB of generated
   data to the same drive, then reads it back and removes the test file.
   No camera video is recorded. Stay on the screen until readback ends.
   Stop test cancels the operation. Do not unplug USB during a write.

Save the results

Choose Finish if other apps still work, then Save report to USB.
Look for BV-iD8-018-1-report-*.jsonl at the USB root. It includes up to
96 recent events across launches. If USB is unavailable, open View log
and photograph each page. Include the last working step, vehicle model,
iDrive and MGU Store versions. Share reports privately. Review Store logs
for personal information before sharing. This app never uploads data.
