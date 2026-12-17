[pkg]: <https://www.npmjs.com/package/maatify-image-upright>
[pkg-stats]: <https://www.npmjs.com/package/maatify-image-upright>

# **maatify-image-upright**

![**Maatify.dev**](https://www.maatify.dev/assets/img/img/maatify_logo_white.svg)
---
[![npm version](https://img.shields.io/npm/v/maatify-image-upright)][pkg]
[![node](https://img.shields.io/node/v/maatify-image-upright)][pkg]
[![Monthly Downloads](https://img.shields.io/npm/dm/maatify-image-upright)][pkg-stats]
[![Total Downloads](https://img.shields.io/npm/dt/maatify-image-upright)][pkg-stats]
[![Stars](https://img.shields.io/github/stars/Maatify-ltd/js-image-upRight)](https://github.com/Maatify-ltd/js-image-upRight/stargazers)

---

A small, dependency-free client-side toolkit for handling **still image** uploads correctly:

- **EXIF orientation correction** — iPhones (and most cameras) save a photo in its raw sensor orientation and record the correct display orientation in an EXIF tag instead of rotating the pixels. Most server-side pipelines ignore that tag, so the photo ends up stored sideways. `normalizeOrientation()` bakes the correct orientation into the pixels before the file ever leaves the browser.
- **HEIC/HEIF → JPEG conversion** — the default format for iPhone photos, which most browsers can't even display. Converted in the same pass as the orientation fix, on every browser that can decode HEIC at all (this is best-effort, not a guarantee — see [`normalizeOrientation`](#api)).
- **A preview that matches the upload** — `attachImagePreview()` shows the user the *actual* file that will be uploaded (normalized, converted), not the raw one, and keeps the `<input>`'s `FileList` in sync so there's no mismatch between what's shown and what's sent.
- **A report of what actually happened** — `normalizeOrientationWithResult()` says whether a photo was corrected, needed nothing, or *couldn't* be corrected, so "this photo may still be sideways" never has to pass silently.
- **Resilient image loading** — `loadImageWithRetry()` retries a signed/presigned URL a few times with a growing delay, for the common case where an object briefly 404s right after upload before becoming readable from every storage node.
- **Upload with progress** — `uploadWithProgress()` wraps `XMLHttpRequest` to give you upload progress and the ability to abort, which `fetch()` still doesn't support natively.

No dependencies, no build step. Plain ES modules, runs directly in any modern browser.

Before wiring it into an upload flow, read [Scope and limits](#scope-and-limits) — it is for **still images**, and converting to JPEG drops transparency.

## Install

```bash
npm install maatify-image-upright
```

## Usage

### Wire a file input to a live, corrected preview

```js
import { attachImagePreview } from 'maatify-image-upright';

const input = document.querySelector('input[type="file"]');
const preview = document.querySelector('img#preview');

const detach = attachImagePreview(input, preview, {
  validate: (file) => file.size <= 10 * 1024 * 1024,
  onInvalid: (file, { action }) => {
    // action is what happened to the <input>: 'restore', 'clear' or 'keep'.
    alert('File too large: ' + file.name);
  },
  onChange: (normalizedFile, { filesSynced, normalization }) => {
    // filesSynced is true when input.files[0] now holds normalizedFile too
    // (so a plain form submit will send it). When the browser didn't allow
    // replacing the FileList, filesSynced is false and input.files[0] is
    // still the original, unprocessed file — upload normalizedFile directly
    // (e.g. with uploadWithProgress()) instead of relying on the form.

    // normalization says what was actually done to the file — see
    // normalizeOrientationWithResult() below.
    if (normalization.status === 'failed') {
      warn('We could not correct this photo; it may upload sideways.');
    }
  },
});

// detach() later if the input is removed from the page.
```

#### What happens to a file `validate()` rejects

A rejected file is **not** left sitting in the `<input>`, where a plain form submit would still send it. By default the last accepted file is put back, so what the preview shows and what the input would submit stay the same thing. Pick a different policy with `invalidSelection`:

| `invalidSelection` | Effect |
|---|---|
| `'restore'` *(default)* | Puts the last accepted file back into the input. With nothing accepted yet, behaves as `'clear'`. |
| `'clear'` | Empties the input, so a rejected file can never be submitted. |
| `'keep'` | Leaves the rejected file in the input. Your code must then block the upload itself. |

`onInvalid(file, meta)` reports what was actually carried out: `meta.action` (`'restore'`, `'clear'` or `'keep'`), `meta.restoredFile`, and `meta.inputUpdated` — which is `false` on a browser that doesn't allow replacing a `FileList`, in which case the action degrades to `'keep'` and handling the rejection is up to you.

> **Changed in 0.2.0.** Before this, a rejected file was left in the `<input>` and it was entirely on the caller to stop it being submitted. Pass `invalidSelection: 'keep'` to get that behavior back.

### Just the orientation/HEIC fix, without wiring a preview

```js
import { normalizeOrientation } from 'maatify-image-upright';

const fixedFile = await normalizeOrientation(file);
```

### Knowing whether the fix actually happened

`normalizeOrientation()` hands back the original file both when nothing needed doing *and* when correction was needed but impossible — a HEIC the browser can't decode, or an EXIF header that won't parse. Those look identical to the caller, which is how an iPhone photo can upload sideways with nothing to say the correction never ran.

`normalizeOrientationWithResult()` returns the file alongside what happened to it:

```js
import { normalizeOrientationWithResult } from 'maatify-image-upright';

const { file, status, reason, orientation, changed } = await normalizeOrientationWithResult(input.files[0]);

switch (status) {
  case 'normalized':  break;                       // corrected; `orientation` is the tag that was fixed
  case 'not-needed':  break;                       // read it, genuinely nothing to do
  case 'skipped':     break;                       // deliberately untouched (GIF/SVG/not an image)
  case 'unsupported':                              // no canvas in this environment
  case 'failed':                                   // may still be rotated — tell the user
    showWarning('This photo could not be corrected and may appear rotated.');
    break;
}

upload(file); // always safe to use, whatever the status
```

| `status` | Meaning | `reason` values |
|---|---|---|
| `'normalized'` | Pixels re-encoded; orientation baked in, format converted if needed. | `reencoded` |
| `'not-needed'` | The source was read and genuinely needed nothing. | `orientation-normal`, `no-exif-orientation` |
| `'skipped'` | Deliberately left alone. | `animated-or-vector`, `unsupported-format`, `already-normalized`, `not-a-file` |
| `'unsupported'` | This environment has no canvas to normalize with. | `no-canvas` |
| `'failed'` | **Correction may have been needed and did not happen.** | `decode-failed`, `exif-unreadable` |

`exif-unreadable` also covers an `Orientation` entry that is not exactly one `SHORT` from 1 to 8, and an EXIF directory that runs outside the JPEG APP1 segment or PNG `eXIf` chunk holding it: such a value is never acted on.

`normalizeOrientation()` is simply `(await normalizeOrientationWithResult(file, options)).file`, so switching between them costs nothing.

### Retry a signed URL that might briefly 404 right after upload

```js
import { loadImageWithRetry, cancelImageRetry } from 'maatify-image-upright';

loadImageWithRetry(imgEl, signedUrl, {
  onGiveUp: () => showBrokenImagePlaceholder(),
});

// Before removing imgEl from the DOM (e.g. re-rendering a list), cancel any
// retry still pending so it doesn't keep the detached element alive:
cancelImageRetry(imgEl);
```

### Upload with progress and the ability to cancel

```js
import { uploadWithProgress } from 'maatify-image-upright';

const { promise, abort } = uploadWithProgress('/api/upload', formData, {
  onProgress: (percent) => progressBar.style.width = percent + '%',
  timeout: 30000, // ms; give up on a hung upload instead of waiting forever
});

cancelButton.onclick = abort;

try {
  const { status, responseText } = await promise;
} catch (error) {
  if (error.aborted) { /* cancelButton was clicked */ }
  if (error.timedOut) { /* the upload didn't finish within `timeout` */ }
}
```

## API

| Export | Signature |
|---|---|
| `normalizeOrientation` | `(file: File, options?: { quality?: number }) => Promise<File>` |
| `normalizeOrientationWithResult` | `(file: File, options?: { quality?: number }) => Promise<{ file: File, changed: boolean, status, reason, orientation: number \| null }>` |
| `attachImagePreview` | `(inputEl, imgEl, options?: { validate?, onInvalid?: (file, { action, restoredFile, inputUpdated }) => void, onChange?: (file, { filesSynced, normalization }) => void, invalidSelection?: 'restore' \| 'clear' \| 'keep', quality? }) => () => void` (returns a detach function) |
| `syncInputFiles` | `(inputEl, file?: File \| null) => boolean` (pass `null` to empty the input) |
| `readFileAsDataURL` | `(file: Blob) => Promise<string>` |
| `loadImageWithRetry` | `(imgEl, src: string, options?: { delays?: number[], onGiveUp?: () => void }) => void` |
| `cancelImageRetry` | `(imgEl) => void` |
| `uploadWithProgress` | `(url, body, options?: { method?, headers?, onProgress?, timeout? }) => { promise: Promise<{status, responseText}>, abort: () => void }` |

## Scope and limits

Read this before wiring it into an upload flow — these are deliberate design decisions, not bugs.

### Still images only

This library normalizes **a single frame**. It is for photos and other still images; it is not an animation-preserving converter.

- **GIF and SVG are returned untouched.** An SVG has no pixel orientation to correct, and re-rasterizing a GIF would destroy its animation, so both are skipped entirely (`status: 'skipped'`).
- **An animated WebP or AVIF *will* be flattened.** It arrives declared as plain `image/webp` / `image/avif`, indistinguishable from a still image by MIME type, so it goes through the canvas pipeline and comes back as a **single-frame JPEG**. If your input can include animated WebP/AVIF, reject it in `validate()` before it reaches this library.

### Transparency is lost when the output is JPEG

Everything that isn't PNG is re-encoded to **JPEG** — including WebP, AVIF and HEIC — and JPEG has no alpha channel.

A WebP or AVIF with transparent areas therefore loses them. Because a canvas starts out transparent *black*, those pixels encode as **black** in the resulting JPEG, not white — so a logo on a transparent background can come back visibly changed, sitting on a black box.

| Source | Output | Transparency |
|---|---|---|
| PNG | PNG | **kept** |
| WebP, AVIF | JPEG | **lost** (transparent → black) |
| HEIC/HEIF, BMP | JPEG | lost (rarely transparent in practice) |
| JPEG | JPEG | n/a (JPEG has none to begin with) |
| GIF, SVG | untouched | n/a (skipped entirely) |

If transparency matters for your use case, keep those files as PNG — route them around `normalizeOrientation()` based on `file.type`, or accept PNG only.

### Large files are not fully read just to check them

Picking a 20 or 40 MB photo does **not** pull the whole file into memory to find out whether it needs correcting. For JPEG and PNG, only the leading bytes are read (via `file.slice()`, 64 KB to start, grown only if the EXIF block genuinely sits further in) — so a photo that is already upright costs one small read and is handed straight back. A file that *does* need correcting is decoded in full, as it must be.

## TypeScript

Type declarations ship with the package — no `@types/` install, nothing to configure:

```ts
import { normalizeOrientationWithResult } from 'maatify-image-upright';
import type { NormalizeResult, NormalizeStatus } from 'maatify-image-upright';
```

`status` and `reason` are string unions rather than plain `string`, so a `switch` over a result can be checked for exhaustiveness — add a status upstream and your handler stops compiling until you cover it.

## Testing

```bash
npm test          # unit tests (node --test) — fast, no browser required
npm run test:types # type-check the shipped .d.ts against a strict usage file
npm run test:e2e  # real-browser E2E tests (Playwright) — see e2e/README.md
```

The unit suite fakes `createImageBitmap`/canvas/`XMLHttpRequest` entirely, so it verifies this library's own orchestration logic (calling the right functions, handling results, race-safety) but never exercises real EXIF orientation decoding or real HEIC decoding — that's delegated to the browser itself. [`e2e/`](e2e/) covers that gap with Playwright: real EXIF-rotated JPEG fixtures (one per orientation value 1-8) and a real HEIC fixture, run through `normalizeOrientation()` and `attachImagePreview()` in actual Chromium, Firefox, and WebKit, asserting the decoded pixels are genuinely upright and that a rejected selection really does leave a real `<input>`'s `FileList` in the state it claims.

## Changelog

See [CHANGELOG.md](CHANGELOG.md). Note that 0.2.0 changed what happens to a file
`validate()` rejects — see [What happens to a file `validate()` rejects](#what-happens-to-a-file-validate-rejects).

## Why

Extracted from a production image-upload flow where photos taken on an iPhone were appearing rotated after upload, and the live preview sometimes showed nothing at all for HEIC files the browser can't decode on its own. Fixing both at the point of file selection — rather than only at upload time — means what the user sees is always what gets stored.

## License

MIT
