# Boot Budget

Boot Budget is a host-side release check for QNX 8.0 image filesystems (IFS). It compares a candidate against an approved `dumpifs` listing, measures the actual candidate artifact in bytes, and fails when the image exceeds its size limit or a required path disappears.

The QNX 8.0 SDK demo shows `mkifs` building an oversized image, `dumpifs` inspecting it, and Boot Budget passing the smaller rebuild. [Watch the demo on YouTube](https://www.youtube.com/watch?v=G2IUXGOBsVU).

## Run the demo

**[Compare the builds in your browser](https://project-demos.alx21.chatgpt.site/boot-budget/)**. Try the smaller build, then remove a required path to see why an image can fail even when it fits.

Install Node.js 20 or newer, then run from this directory on Windows or Linux.

```sh
node demo/run.mjs
```

The demo generates a baseline, a candidate, and a fixed build. A 1.25 MiB candidate **fails** a 1 MiB limit. The diff points to `/proc/boot/diagnostics.bundle`, which grew from 64 KiB to 448 KiB. The fixed artifact keeps a smaller bundle and **passes** at 960 KiB, leaving 64 KiB of headroom. [Copy the CI command](#check-a-saved-listing-in-ci). The runner checks both process exit codes and exits successfully only when it observes the expected failure and recovery.

The demo uses labeled synthetic artifacts and listings in the documented QNX format. It runs with Node.js alone. To retain its input files, run `node demo/run.mjs --keep demo-output` with a new directory. For a data-only IFS built with `mkifs`, see [the licensed SDK replay](demo/qnx-replay.md).

In `demo-output`, `baseline.synthetic.dumpifs.txt` stands in for the output of `dumpifs baseline.ifs > baseline.txt`. For `dumpifs candidate.ifs > candidate.txt`, the demo passes `oversized.synthetic.dumpifs.txt` to `--listing` on the first run and `fixed.synthetic.dumpifs.txt` on the second.

For size checks, `baseline.synthetic.bin` stands in for `baseline.ifs` (`--baseline-image`). The two builds use `oversized.synthetic.bin` and `fixed.synthetic.bin` in turn for `candidate.ifs` (`--image`). Both use `boot-budget.json` (`--policy`) for the 1 MiB limit and three required paths.

## Check a QNX 8.0 build

Use a licensed **QNX SDP 8.0** host on Windows or Linux. Initialize the SDP environment so `mkifs` and `dumpifs` are on `PATH`. Use the buildfile for your target. An x86-64 QNX 8.0 QEMU target is suitable for testing the resulting image. The gate itself runs on the host. [QNX SDP setup](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.qnxsdp.quickstart/topic/install_host.html) · [Building an OS image](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.building/topic/os_images/image_build.html)

1. Capture the approved baseline's complete default listing. Archive `baseline.txt` alongside the corresponding `baseline.ifs` in your build artifacts.

   ```sh
   dumpifs baseline.ifs > baseline.txt
   ```

2. Store your limit and required image paths in `boot-budget.json`. Replace the sample values with paths and a limit for your target. Paths use the spelling shown by `dumpifs`, with a leading `/`.

   ```json
   {
     "maxImageBytes": 16777216,
     "requiredPaths": ["/proc/boot/procnto-smp-instr", "/proc/boot/startup.sh"]
   }
   ```

   Each policy key may appear only once. Boot Budget decodes JSON escapes before comparing names, so using both `maxImageBytes` and `max\u0049mageBytes` is a policy error (exit `2`).

3. Build a candidate and run the gate. The gate invokes `dumpifs` on this candidate by default. `--baseline-image` is optional and adds the exact stored-byte change from the baseline.

   ```sh
   mkifs -nn board.build candidate.ifs
   node boot-budget.mjs check --baseline baseline.txt --baseline-image baseline.ifs --image candidate.ifs --policy boot-budget.json
   ```

   Use `--dumpifs /path/to/dumpifs` for a different SDK installation. To check off the SDK host, export the complete candidate listing with `dumpifs candidate.ifs > candidate.txt`, then add `--listing candidate.txt`. Keep the listing and the exact artifact paired in your CI storage. A saved listing is trusted as supplied. [mkifs](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/m/mkifs.html) · [dumpifs](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/d/dumpifs.html)

## Check a saved listing in CI

On a Node.js 20+ runner without the QNX SDK, you need both the saved candidate listing and its matching artifact file. Boot Budget reads paths from the listing and measures bytes from the file. It cannot verify that the two match. Run this as the last command in the step so a nonzero exit code fails the job.

```sh
node boot-budget.mjs check --baseline baseline.txt --baseline-image baseline.ifs \
  --image candidate.ifs --listing candidate.txt --policy boot-budget.json --json > report.json
```

## Read the result

| Exit code | Meaning |
| --- | --- |
| `0` | Stored artifact is at or below the limit and every required path is listed. |
| `1` | Image size is over budget or a required path is missing. |
| `2` | Input, capture, or policy error. |

Add `--json` to archive the versioned report with all changes, exact byte counts, and each required-path check. The terminal prints the 12 largest entry changes. Added and removed entries, regular-file size changes, type changes, and symlink retargets are reported. Required path rules check for listed files, directories, and symlinks by exact path.

The limit uses the shipped file's length, including compression, headers, and padding present in that artifact. Per-entry deltas come from `dumpifs` and help find contributors. Compression and alignment can make the stored artifact delta differ from the sum of listed file deltas. A same-size content change is outside the scope of the default listing. [QNX image storage](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.building/topic/ipl/ipl_image_storage.html)

Boot Budget accepts complete default `dumpifs` listings with either the documented `Offset Size Name` columns and `Checksums` footer or the SDK’s `Offset Size Entry Name` columns and image trailer. It reads UTF-8 or BOM-marked UTF-16 exports. For a post-processing format that `dumpifs` cannot read, retain the unfiltered listing from the same build and pass it with the final artifact via `--listing`. [dumpifs caveats](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/d/dumpifs.html)

## Verify

Run `node --test` to check parsing, policy evaluation, and CLI exit statuses. The bundled Windows demo uses synthetic data. The [licensed SDK replay](demo/qnx-replay.md) was verified with real `mkifs` builds and live `dumpifs` output. The 459,172-byte candidate failed the 197,028-byte limit. The 131,492-byte rebuild passed. A third, under-budget build failed because `/etc/boot.conf` was absent.

[MIT license](LICENSE)
