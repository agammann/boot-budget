# Boot Budget · Devpost draft

**Category** — Developer Tooling & Host Tools

**Pitch** — Keep QNX 8.0 boot images within their release budget. Boot Budget flags missing startup paths, explains which IFS entries changed, and fails CI on an oversized image.

## Project story

Boot-image regressions can show up late when a release image grows beyond its storage budget. A size failure tells an engineer how far over the budget the build is. Boot Budget also shows where to look.

Boot Budget reads QNX 8.0 `dumpifs` output, compares baseline and candidate IFS entries by path, and checks a JSON policy for the actual candidate artifact's size and required paths. The command runs on a development host and returns distinct exit codes for passing checks, policy failures, and input errors. Its JSON report can be archived alongside a CI build. The stored size and per-file listing deltas stay separate so compressed or padded images are evaluated against the correct budget.

In the synthetic Windows demo, a diagnostics bundle pushes a release to 1.25 MiB against a 1 MiB limit. The CLI identifies the bundle's growth and exits `1`. Rebuilding with the smaller bundle brings the artifact to 960 KiB and the same policy passes with exit `0`.

## QNX 8.0 evidence

- `lib/dumpifs.mjs` parses the documented QNX 8.0 listing and the installed SDK’s `Entry` column and trailer. Both formats include hexadecimal sizes, directory entries, and links.
- `boot-budget.mjs` can invoke the SDP's `dumpifs` against the candidate image itself and check the length of that artifact.
- `README.md` records the QNX SDP 8.0 `mkifs` and `dumpifs` workflow. In a live SDK replay, a 459,172-byte image failed a 197,028-byte policy. The 131,492-byte rebuild passed. A separate under-budget image failed because a required file was absent.

A public open-source repository and public YouTube demo URL are required for the actual entry. [Official rules](https://qnx.devpost.com/rules)
