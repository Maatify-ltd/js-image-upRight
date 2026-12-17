# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.2] — 2026-12-17

### Fixed

- **A malformed EXIF `Orientation` entry is no longer acted on.** The reader took
  the first 16-bit value of any entry tagged `0x0112`, whatever its field type or
  count, so an entry declaring two values (`count: 2`, `[6, 1]`) was read as
  orientation 6 and the photo was rotated. The entry now has to be exactly what EXIF
  defines — one `SHORT` from 1 to 8 — and IFD0, with its whole entry table, has to
  lie inside the JPEG APP1 segment or PNG `eXIf` chunk that holds it, rather than
  running on into the bytes that follow. Anything else is reported as
  `status: 'failed'` / `reason: 'exif-unreadable'` and the original file comes back
  without a re-encode, the same fail-open path as any other unparsable header.

## [0.2.1] — 2026-12-02

### Added

- **TypeScript declarations.** The package now ships `.d.ts` files for every
  export and declares them through the `exports` map, so editors and `tsc`
  pick them up with no `@types/` package and no `skipLibCheck` workaround.
  Statuses and reasons are modelled as string unions, so a `switch` over
  `NormalizeResult['status']` can be checked for exhaustiveness.

  A compile-only usage file (`typecheck/usage.ts`) is type-checked under
  `strict` by `npm run test:types` in CI, so declarations that drift from the
  source fail the build rather than someone's editor.

### Changed

- npm `description` and `keywords` rewritten to match how people actually
  search — the description was long enough to be truncated in npm's search
  listings and led with words nobody types. No behavior change.

## [0.2.0] — 2026-12-02

### Changed

- **A file rejected by `validate()` no longer stays in the `<input>`.** It used to be
  left there, where a plain form submit would still have sent it, while the preview
  showed the previously accepted image. By default the last accepted file is now
  restored, so the preview and the input agree again.

  The new `invalidSelection` option picks the policy — `'restore'` (default),
  `'clear'`, or `'keep'` for the previous behavior. `onInvalid` gained a second
  argument reporting what was actually carried out:
  `{ action, restoredFile, inputUpdated }`.

- **An unparsable EXIF header is reported instead of being treated as "no orientation
  tag".** It still fails open — the same file comes back and the upload is never
  blocked — but it now surfaces as `status: 'failed'` / `reason: 'exif-unreadable'`.

- `syncInputFiles(inputEl, file)` accepts `null` as the file, which empties the
  input's selection.

### Added

- **`normalizeOrientationWithResult()`** — returns the file alongside
  `{ changed, status, reason, orientation }`. `normalizeOrientation()` returns the
  input file both when nothing needed doing *and* when correction was needed but
  impossible, so an iPhone photo could upload sideways with nothing to say the fix
  never ran. `status` is one of `normalized`, `not-needed`, `skipped`, `unsupported`,
  or `failed` — the last meaning correction may have been needed and did not happen.

  `attachImagePreview()` passes it to `onChange` as `meta.normalization`.
  `normalizeOrientation()` is unchanged for existing callers.

- **`timeout` option for `uploadWithProgress()`** — gives up on a hung upload instead
  of waiting forever; the rejection carries `timedOut: true`.

- Documented scope and limits in the README: this library normalizes a **single
  frame** (an *animated* WebP/AVIF is indistinguishable by MIME type and gets
  flattened to a one-frame JPEG), and everything that isn't PNG re-encodes to JPEG,
  which has no alpha channel — transparent pixels come back **black**, not white.

### Performance

- **Large files are no longer read in full just to check them.** Picking a 20–40 MB
  photo used to read the entire file into an `ArrayBuffer` to learn its orientation
  tag already said 1. Only the metadata prefix is read now, via `file.slice()` —
  64 KB to start, grown only when the EXIF block genuinely sits further in. A 5 MB
  JPEG needing no correction costs one 64 KB read instead of 5 MB. Falls back to a
  full read where `slice()` is unavailable.

- **JPEG/PNG whose EXIF orientation is already normal skip the canvas re-encode
  entirely.** A file with no EXIF data (most screenshots) or an explicit orientation
  of 1 is returned untouched rather than paying for a lossy round trip.

### Testing

- Real-browser E2E suite (Playwright) covering EXIF orientations 1–8 against
  committed rotated JPEG fixtures, a real HEIC fixture, and a real
  `<input type="file">` — run against Chromium, Firefox and WebKit. 60 unit tests
  and 45 E2E tests.

## [0.1.1] — 2026-10-17

### Fixed

- A source re-encoded to a different format is renamed to match its real content
  (a `.webp` re-encoded to JPEG is named `.jpg`, not left lying about its format).
- A preview race where a slow normalization for a superseded selection could land
  after the fact and overwrite a newer one.
- HEIC/HEIF files reporting an empty `file.type`, as seen on some Android browsers,
  are now detected by extension instead of being skipped.

## [0.1.0] — 2026-10-17

Initial release: EXIF orientation correction, HEIC/HEIF → JPEG conversion, a preview
kept in sync with the `<input>`'s `FileList`, signed-URL retry, and upload with
progress.

[0.2.1]: https://github.com/Maatify-ltd/js-image-upRight/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/Maatify-ltd/js-image-upRight/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/Maatify-ltd/js-image-upRight/releases/tag/v0.1.1
[0.1.0]: https://www.npmjs.com/package/maatify-image-upright/v/0.1.0
