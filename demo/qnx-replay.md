# Replay with QNX SDP 8.0

This optional replay uses a licensed QNX SDP 8.0 toolchain to generate and inspect a data-only IFS. It omits bootstrap and startup components, so no guest or target hardware is needed. Run the commands from a Bash shell with `mkifs`, `dumpifs`, and Node.js on your path. The supplied no-SDK demo is the flow verified in this workspace. [QNX OS images](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.building/topic/os_images/images_about.html) · [mkifs reference](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/m/mkifs.html)

From the repository root, prepare a new scratch directory and build the baseline. The relative host file in the buildfile becomes `/proc/boot/diagnostics.bundle` in the image. [Specifying target paths](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.building/topic/buildfiles/nto_files_target.html)

```bash
mkdir qnx-replay
cd qnx-replay
cat > replay.build <<'EOF'
/etc/boot.conf = {
profile=production
}
/proc/boot/diagnostics.bundle = ./diagnostics.bundle
EOF

node -e 'require("node:fs").writeFileSync("diagnostics.bundle", Buffer.alloc(64 * 1024, 73))'
mkifs -nn replay.build baseline.ifs
dumpifs baseline.ifs > baseline.txt
node -e 'const fs = require("node:fs"); console.log(JSON.stringify({maxImageBytes: fs.statSync("baseline.ifs").size + 128 * 1024, requiredPaths: ["/etc/boot.conf"]}, null, 2))' > boot-budget.json
```

Build the candidate with the full bundle. The gate should report the larger bundle and exit `1`. Boot Budget runs `dumpifs` for the candidate through the toolchain on your path. [dumpifs reference](https://www.qnx.com/developers/docs/8.0/com.qnx.doc.neutrino.utilities/topic/d/dumpifs.html)

```bash
node -e 'require("node:fs").writeFileSync("diagnostics.bundle", Buffer.alloc(448 * 1024, 73))'
mkifs -nn replay.build candidate.ifs
node ../boot-budget.mjs check --baseline baseline.txt --baseline-image baseline.ifs --image candidate.ifs --policy boot-budget.json
```

Replace the full bundle with the smaller boot-time bundle and rebuild. The image should pass the same policy and return `0`.

```bash
node -e 'require("node:fs").writeFileSync("diagnostics.bundle", Buffer.alloc(128 * 1024, 73))'
mkifs -nn replay.build fixed.ifs
node ../boot-budget.mjs check --baseline baseline.txt --baseline-image baseline.ifs --image fixed.ifs --policy boot-budget.json
```
