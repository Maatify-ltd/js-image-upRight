import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOrientation, normalizeOrientationWithResult } from '../src/orientation.js';

function makeFakeCanvas(blobContent) {
    return {
        width: 0,
        height: 0,
        getContext() {
            return { drawImage() {} };
        },
        toBlob(callback, type) {
            callback(new Blob([blobContent], { type: type || 'image/jpeg' }));
        },
    };
}

function installFakeDocument(blobContent) {
    globalThis.document = {
        createElement(tag) {
            if (tag === 'canvas') return makeFakeCanvas(blobContent);
            return {};
        },
    };
}

function uninstallFakeDom() {
    delete globalThis.document;
    delete globalThis.createImageBitmap;
    delete globalThis.Image;
    if (globalThis.URL) {
        delete globalThis.URL.createObjectURL;
        delete globalThis.URL.revokeObjectURL;
    }
}

async function arrayBufferToString(blobLike) {
    return Buffer.from(await blobLike.arrayBuffer()).toString('utf8');
}

/**
 * A minimal 26-byte TIFF IFD0 with a single Orientation (0x0112) entry.
 * `entry` bends that entry out of shape for the malformed-entry tests: its
 * field `type`, its `count`, a `second` SHORT stored after the value, and
 * where IFD0 claims to start (`ifd0Offset`).
 */
function buildTiffOrientationBytes(orientation, littleEndian = true, entry = {}) {
    const { type = 3, count = 1, second = 0, ifd0Offset = 8 } = entry;
    const buffer = new ArrayBuffer(26);
    const view = new DataView(buffer);
    if (littleEndian) {
        view.setUint8(0, 0x49);
        view.setUint8(1, 0x49); // "II"
    } else {
        view.setUint8(0, 0x4d);
        view.setUint8(1, 0x4d); // "MM"
    }
    view.setUint16(2, 42, littleEndian);
    view.setUint32(4, ifd0Offset, littleEndian); // IFD0 starts right after the 8-byte header
    view.setUint16(8, 1, littleEndian); // 1 entry
    view.setUint16(10, 0x0112, littleEndian); // tag: Orientation
    view.setUint16(12, type, littleEndian); // type: SHORT
    view.setUint32(14, count, littleEndian); // count: 1
    view.setUint16(18, orientation, littleEndian); // value
    view.setUint16(20, second, littleEndian); // a second SHORT, only meaningful when count is 2
    view.setUint32(22, 0, littleEndian); // next IFD offset: none
    return new Uint8Array(buffer);
}

/** A JPEG with a real SOI + APP1/Exif segment carrying the given orientation. */
function buildJpegWithOrientation(orientation, littleEndian = true, entry = {}) {
    const tiff = buildTiffOrientationBytes(orientation, littleEndian, entry);
    const exifBlockLength = 6 + tiff.length; // "Exif\0\0" + TIFF
    const app1Length = 2 + exifBlockLength; // length field counts itself
    const bytes = new Uint8Array(2 + 2 + 2 + exifBlockLength);
    const view = new DataView(bytes.buffer);
    view.setUint16(0, 0xffd8, false); // SOI
    view.setUint16(2, 0xffe1, false); // APP1
    view.setUint16(4, app1Length, false);
    bytes.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
    bytes.set(tiff, 12);
    return bytes;
}

/** A valid-but-empty JPEG (SOI immediately followed by EOI, no APP1 at all). */
function buildPlainJpeg() {
    return new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
}

/** A PNG chunk: 4-byte length, 4-byte type, payload, 4-byte (unchecked) CRC. */
function buildPngChunk(type, payload = new Uint8Array(0)) {
    const chunk = new Uint8Array(4 + 4 + payload.length + 4);
    new DataView(chunk.buffer).setUint32(0, payload.length, false);
    for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
    chunk.set(payload, 8);
    return chunk;
}

function concatBytes(parts) {
    const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A PNG with a real `eXIf` chunk carrying the given orientation. */
function buildPngWithOrientation(orientation, littleEndian = true, entry = {}) {
    return concatBytes([
        PNG_SIGNATURE,
        buildPngChunk('eXIf', buildTiffOrientationBytes(orientation, littleEndian, entry)),
        buildPngChunk('IDAT', new Uint8Array(8)),
        buildPngChunk('IEND'),
    ]); // every CRC left as zero — the parser never checks them
}

/** A structurally real PNG with no `eXIf` chunk — what a screenshot looks like. */
function buildPlainPng() {
    return concatBytes([
        PNG_SIGNATURE,
        buildPngChunk('IHDR', new Uint8Array(13)),
        buildPngChunk('IDAT', new Uint8Array(8)),
        buildPngChunk('IEND'),
    ]);
}

test('normalizeOrientation converts a HEIC photo to a normalized JPEG via createImageBitmap', async (t) => {
    installFakeDocument('NORMALIZED-VIA-BITMAP');
    globalThis.createImageBitmap = async () => ({ width: 10, height: 20, close() {} });
    t.after(uninstallFakeDom);

    const original = new File(['HEIC-BYTES'], 'IMG_0001.HEIC', { type: 'image/heic' });
    const result = await normalizeOrientation(original);

    assert.notEqual(result, original, 'must return a new File, not the original HEIC one');
    assert.equal(result.type, 'image/jpeg');
    assert.equal(result.name, 'IMG_0001.jpg');
    assert.equal(result.__orientationNormalized, true);
    assert.equal(await arrayBufferToString(result), 'NORMALIZED-VIA-BITMAP');
});

test('normalizeOrientation keeps PNG as PNG', async (t) => {
    installFakeDocument('NORMALIZED-PNG');
    globalThis.createImageBitmap = async () => ({ width: 5, height: 5, close() {} });
    t.after(uninstallFakeDom);

    // Orientation 6 (needs correction) so the re-encode pipeline actually runs.
    const original = new File([buildPngWithOrientation(6)], 'screenshot.png', { type: 'image/png' });
    const result = await normalizeOrientation(original);

    assert.equal(result.type, 'image/png');
    assert.equal(result.name, 'screenshot.png');
});

test('normalizeOrientation is a no-op when the file is already normalized', async (t) => {
    installFakeDocument('SHOULD-NOT-BE-USED-TWICE');
    globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
    t.after(uninstallFakeDom);

    // Orientation 6 (needs correction) so the first call actually re-encodes
    // and flags the result, instead of short-circuiting on "nothing to fix".
    const original = new File([buildJpegWithOrientation(6)], 'a.jpg', { type: 'image/jpeg' });
    const once = await normalizeOrientation(original);
    const twice = await normalizeOrientation(once);

    assert.notEqual(once, original, 'sanity check: the first call must have actually re-encoded');
    assert.equal(twice, once, 'a second call must return the exact same File, not re-encode it');
});

test('normalizeOrientation leaves SVG and GIF untouched (no pixel orientation / would break animation)', async () => {
    const svg = new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' });
    const gif = new File(['GIF89a'], 'anim.gif', { type: 'image/gif' });

    assert.equal(await normalizeOrientation(svg), svg);
    assert.equal(await normalizeOrientation(gif), gif);
});

test('normalizeOrientation returns the original file when no browser APIs are available', async () => {
    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(file);
    assert.equal(result, file);
});

test('a WebP source re-encoded to JPEG is renamed .jpg, not left as .webp', async (t) => {
    installFakeDocument('NORMALIZED-FROM-WEBP');
    globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
    t.after(uninstallFakeDom);

    const original = new File(['WEBP-BYTES'], 'photo.webp', { type: 'image/webp' });
    const result = await normalizeOrientation(original);

    assert.equal(result.type, 'image/jpeg', 'the actual re-encoded bytes are JPEG');
    assert.equal(result.name, 'photo.jpg', 'the extension must match the real content, not the source format');
});

test('a BMP source with no extension at all still gets a usable .jpg name', async (t) => {
    installFakeDocument('NORMALIZED-NO-EXT');
    globalThis.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });
    t.after(uninstallFakeDom);

    const original = new File(['BMP-BYTES'], 'photo', { type: 'image/bmp' });
    const result = await normalizeOrientation(original);

    assert.equal(result.name, 'photo.jpg');
});

test('a HEIC file with an empty file.type (seen on some Android browsers) is still normalized via its extension', async (t) => {
    installFakeDocument('NORMALIZED-FROM-TYPELESS-HEIC');
    globalThis.createImageBitmap = async () => ({ width: 6, height: 6, close() {} });
    t.after(uninstallFakeDom);

    // No `type` at all — the real-world failure mode this guards against.
    const original = new File(['HEIC-BYTES'], 'IMG_0002.heic', { type: '' });
    const result = await normalizeOrientation(original);

    assert.notEqual(result, original, 'must not be silently skipped just because file.type is empty');
    assert.equal(result.type, 'image/jpeg');
    assert.equal(result.name, 'IMG_0002.jpg');
});

test('an out-of-range quality option falls back to the default instead of being passed through as-is', async (t) => {
    installFakeDocument('IGNORED');
    let seenQuality = null;
    globalThis.document.createElement = (tag) => {
        if (tag !== 'canvas') return {};
        return {
            width: 0,
            height: 0,
            getContext: () => ({ drawImage() {} }),
            toBlob(callback, type, quality) {
                seenQuality = quality;
                callback(new Blob(['x'], { type }));
            },
        };
    };
    globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
    t.after(uninstallFakeDom);

    // Orientation 6 (needs correction) so the re-encode pipeline actually runs.
    const file = new File([buildJpegWithOrientation(6)], 'a.jpg', { type: 'image/jpeg' });
    await normalizeOrientation(file, { quality: 5 });
    assert.equal(seenQuality, 0.95);

    await normalizeOrientation(file, { quality: -1 });
    assert.equal(seenQuality, 0.95);

    await normalizeOrientation(file, { quality: 0.5 });
    assert.equal(seenQuality, 0.5, 'a valid quality must still be honored');
});

test('normalizeOrientation falls back to the <img> + canvas path when createImageBitmap is unavailable', async (t) => {
    installFakeDocument('NORMALIZED-VIA-IMG-ELEMENT');
    t.after(uninstallFakeDom);

    class FakeImage {
        set src(value) {
            this._src = value;
            queueMicrotask(() => {
                this.naturalWidth = 3;
                this.naturalHeight = 4;
                if (typeof this.onload === 'function') this.onload();
            });
        }
        get src() {
            return this._src;
        }
    }
    globalThis.Image = FakeImage;
    globalThis.URL.createObjectURL = () => 'blob:fake-url';
    globalThis.URL.revokeObjectURL = () => {};

    // Orientation 6 (needs correction) so the re-encode pipeline actually runs.
    const original = new File([buildJpegWithOrientation(6)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(original);

    assert.notEqual(result, original);
    assert.equal(await arrayBufferToString(result), 'NORMALIZED-VIA-IMG-ELEMENT');
});

// --- skip-re-encoding when orientation is already normal -----------------

/**
 * Installs a fake document/createImageBitmap pair that would prove,
 * via `callCount`, whether the canvas re-encode pipeline actually ran.
 * Used by the tests below to assert the pipeline is *not* reached.
 */
function installTrackedFakeDom() {
    const calls = { createImageBitmap: 0, toBlob: 0 };
    globalThis.createImageBitmap = async () => {
        calls.createImageBitmap += 1;
        return { width: 1, height: 1, close() {} };
    };
    globalThis.document = {
        createElement(tag) {
            if (tag !== 'canvas') return {};
            return {
                width: 0,
                height: 0,
                getContext: () => ({ drawImage() {} }),
                toBlob(callback, type) {
                    calls.toBlob += 1;
                    callback(new Blob(['SHOULD-NOT-BE-PRODUCED'], { type: type || 'image/jpeg' }));
                },
            };
        },
    };
    return calls;
}

test('normalizeOrientation skips re-encoding a JPEG with no EXIF data at all (e.g. a desktop screenshot)', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const original = new File([buildPlainJpeg()], 'screenshot.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(original);

    assert.equal(result, original, 'must return the exact original File, unmodified');
    assert.equal(calls.createImageBitmap, 0, 'must never touch createImageBitmap');
    assert.equal(calls.toBlob, 0, 'must never re-encode through canvas');
});

test('normalizeOrientation skips re-encoding a JPEG whose EXIF orientation is already 1', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const original = new File([buildJpegWithOrientation(1)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(original);

    assert.equal(result, original);
    assert.equal(calls.createImageBitmap, 0);
    assert.equal(calls.toBlob, 0);
});

test('normalizeOrientation skips re-encoding a PNG with no eXIf chunk at all', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const original = new File([buildPlainPng()], 'screenshot.png', { type: 'image/png' });
    const result = await normalizeOrientation(original);

    assert.equal(result, original);
    assert.equal(calls.createImageBitmap, 0);
    assert.equal(calls.toBlob, 0);
});

test('normalizeOrientation skips re-encoding a PNG whose EXIF orientation is already 1', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const original = new File([buildPngWithOrientation(1)], 'photo.png', { type: 'image/png' });
    const result = await normalizeOrientation(original);

    assert.equal(result, original);
    assert.equal(calls.createImageBitmap, 0);
    assert.equal(calls.toBlob, 0);
});

test('normalizeOrientation still re-encodes a JPEG whose EXIF orientation needs correction', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const original = new File([buildJpegWithOrientation(6)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(original);

    assert.notEqual(result, original);
    assert.equal(calls.createImageBitmap, 1);
});

test('normalizeOrientation still re-encodes a PNG whose EXIF orientation needs correction', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const original = new File([buildPngWithOrientation(3)], 'photo.png', { type: 'image/png' });
    const result = await normalizeOrientation(original);

    assert.notEqual(result, original);
    assert.equal(calls.createImageBitmap, 1);
});

test('normalizeOrientation reads a big-endian ("MM") EXIF orientation just as well as little-endian', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const normal = new File([buildJpegWithOrientation(1, false)], 'a.jpg', { type: 'image/jpeg' });
    assert.equal(await normalizeOrientation(normal), normal, 'orientation 1 (MM) must still be skipped');

    const rotated = new File([buildJpegWithOrientation(6, false)], 'b.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(rotated);
    assert.notEqual(result, rotated, 'orientation 6 (MM) must still be re-encoded');
    assert.equal(calls.createImageBitmap, 1);
});

test('normalizeOrientation treats an unparsable/corrupted EXIF block as absent rather than throwing', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    // A JPEG with a real APP1/Exif signature, but an IFD0 offset that points
    // past the end of the buffer — must be treated like "no orientation
    // found" (skip), not crash normalizeOrientation().
    const bytes = buildJpegWithOrientation(6);
    const corrupted = new Uint8Array(bytes);
    // The TIFF header starts right after "SOI(2) + APP1 marker(2) + length(2) + Exif\0\0(6)" = offset 12.
    // Its IFD0 offset field is 4 bytes at offset 12 + 4 = 16; point it way out of bounds.
    new DataView(corrupted.buffer).setUint32(16, 0xffffff, true);

    const original = new File([corrupted], 'broken.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientation(original);

    assert.equal(result, original, 'corrupted/unreadable EXIF must be treated as absent, not rejected or re-encoded');
    assert.equal(calls.createImageBitmap, 0);
});

test('normalizeOrientation still converts WebP/BMP to JPEG even when a (hypothetical) orientation would be normal', async (t) => {
    // WebP/BMP always need a format change to JPEG regardless of orientation,
    // so the EXIF-skip optimization must never apply to them.
    installFakeDocument('NORMALIZED-FORMAT-CHANGE');
    globalThis.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });
    t.after(uninstallFakeDom);

    const webp = new File(['WEBP-BYTES'], 'photo.webp', { type: 'image/webp' });
    const result = await normalizeOrientation(webp);

    assert.notEqual(result, webp);
    assert.equal(result.type, 'image/jpeg');
});

// --- reading only the metadata prefix, not the whole file ----------------

/**
 * Builds a JPEG of `SOI + [filler APP2 segments] + APP1/Exif + padding + EOI`.
 * `app2` pushes the EXIF segment past the initial read window; `pad` makes
 * the file large *after* the metadata, which is the shape of a real photo —
 * tiny header, many megabytes of entropy-coded pixels.
 */
function buildLargeJpeg(orientation, { app2 = 0, pad = 0 } = {}) {
    const parts = [new Uint8Array([0xff, 0xd8])]; // SOI

    // A real JPEG segment maxes out at 65535 bytes, so a large filler has to
    // be several back-to-back APP2 segments rather than one oversized one.
    let remaining = app2;
    while (remaining > 0) {
        const payload = Math.min(remaining, 65533);
        const segment = new Uint8Array(4 + payload);
        const view = new DataView(segment.buffer);
        view.setUint16(0, 0xffe2, false); // APP2
        view.setUint16(2, 2 + payload, false);
        parts.push(segment);
        remaining -= payload;
    }

    parts.push(buildJpegWithOrientation(orientation).slice(2)); // drop its own SOI
    if (pad) parts.push(new Uint8Array(pad));
    parts.push(new Uint8Array([0xff, 0xd9])); // EOI
    return concatBytes(parts);
}

/**
 * A File-like wrapper that records the size of every read made against it,
 * so a test can assert how much of the file was actually pulled into memory.
 */
function trackingFile(bytes, name, type, { withSlice = true } = {}) {
    const file = new File([bytes], name, { type });
    const reads = [];
    const tracked = {
        name,
        type,
        size: file.size,
        reads,
        get bytesRead() {
            return reads.reduce((total, n) => total + n, 0);
        },
        arrayBuffer() {
            reads.push(file.size);
            return file.arrayBuffer();
        },
    };
    if (withSlice) {
        tracked.slice = (start, end) => {
            reads.push(end - start);
            return file.slice(start, end);
        };
    }
    return tracked;
}

const ONE_MB = 1024 * 1024;

test('a multi-megabyte photo that needs no correction is never read past its metadata', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    // The real-world cost this guards against: picking a 20-40 MB photo used
    // to mean decoding the whole thing into an ArrayBuffer just to discover
    // its orientation tag already said 1.
    const file = trackingFile(buildLargeJpeg(1, { pad: 5 * ONE_MB }), 'big.jpg', 'image/jpeg');
    const result = await normalizeOrientationWithResult(file);

    assert.equal(result.status, 'not-needed');
    assert.equal(result.orientation, 1);
    assert.equal(calls.toBlob, 0);
    assert.ok(file.size > 5 * ONE_MB, 'sanity check: the fixture really is large');
    assert.ok(
        file.bytesRead <= 64 * 1024,
        `must read only the leading metadata, not the whole file (read ${file.bytesRead} of ${file.size} bytes)`,
    );
});

test('EXIF that sits past the initial read window is still found, by growing the read', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    // 200 KB of other metadata (an ICC profile, say) ahead of the EXIF
    // segment, so the first 64 KB read can't reach it.
    const file = trackingFile(buildLargeJpeg(6, { app2: 200 * 1024, pad: 5 * ONE_MB }), 'big.jpg', 'image/jpeg');
    const result = await normalizeOrientationWithResult(file);

    assert.equal(result.status, 'normalized', 'reading a prefix must not cause a real orientation to be missed');
    assert.equal(result.orientation, 6);
    assert.equal(calls.createImageBitmap, 1);
    assert.ok(file.reads.length > 1, 'the read must have grown rather than giving up');
    assert.ok(
        file.bytesRead < file.size,
        `must still stop short of the whole file (read ${file.bytesRead} of ${file.size} bytes)`,
    );
});

test('a file-like object without slice() still works, by reading it whole', async (t) => {
    const calls = installTrackedFakeDom();
    t.after(uninstallFakeDom);

    const file = trackingFile(buildLargeJpeg(1, { pad: ONE_MB }), 'big.jpg', 'image/jpeg', { withSlice: false });
    const result = await normalizeOrientationWithResult(file);

    assert.equal(result.status, 'not-needed', 'the prefix read is an optimization, never a requirement');
    assert.equal(result.orientation, 1);
    assert.equal(calls.toBlob, 0);
});

// --- the result metadata: processed / not needed / failed ----------------

test('normalizeOrientationWithResult reports a re-encode as normalized, with the orientation it corrected', async (t) => {
    installFakeDocument('NORMALIZED');
    globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
    t.after(uninstallFakeDom);

    const original = new File([buildJpegWithOrientation(6)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientationWithResult(original);

    assert.equal(result.status, 'normalized');
    assert.equal(result.reason, 'reencoded');
    assert.equal(result.orientation, 6);
    assert.equal(result.changed, true);
    assert.notEqual(result.file, original);
});

test('normalizeOrientationWithResult tells an upright photo apart from one it could not read', async (t) => {
    installTrackedFakeDom();
    t.after(uninstallFakeDom);

    // This is the distinction normalizeOrientation() alone cannot express:
    // all three of these hand back the original file unchanged.
    const upright = await normalizeOrientationWithResult(
        new File([buildJpegWithOrientation(1)], 'upright.jpg', { type: 'image/jpeg' }),
    );
    assert.deepEqual(
        { status: upright.status, reason: upright.reason, orientation: upright.orientation },
        { status: 'not-needed', reason: 'orientation-normal', orientation: 1 },
    );

    const noExif = await normalizeOrientationWithResult(
        new File([buildPlainJpeg()], 'screenshot.jpg', { type: 'image/jpeg' }),
    );
    assert.deepEqual(
        { status: noExif.status, reason: noExif.reason },
        { status: 'not-needed', reason: 'no-exif-orientation' },
    );

    // A JPEG whose APP1/Exif signature is real but whose TIFF block doesn't
    // parse. Previously indistinguishable from "no orientation tag" — so an
    // iPhone photo could stay sideways with nothing to say it hadn't been
    // corrected. Still fails open (same file back), but now it says so.
    const bytes = buildJpegWithOrientation(6);
    const corrupted = new Uint8Array(bytes);
    new DataView(corrupted.buffer).setUint32(16, 0xffffff, true);
    const unreadable = await normalizeOrientationWithResult(
        new File([corrupted], 'broken.jpg', { type: 'image/jpeg' }),
    );
    assert.deepEqual(
        { status: unreadable.status, reason: unreadable.reason, changed: unreadable.changed },
        { status: 'failed', reason: 'exif-unreadable', changed: false },
    );
});

test('an Orientation entry that is not exactly one SHORT, or a directory outside its block, is unreadable and never acted on', async (t) => {
    installFakeDocument('SHOULD-NOT-BE-USED');
    let decodes = 0;
    globalThis.createImageBitmap = async () => {
        decodes++;
        return { width: 10, height: 20, close() {} };
    };
    t.after(uninstallFakeDom);

    // A JPEG whose APP1 segment ends `cut` bytes early, with as many bytes of
    // scan data after it: IFD0 is still inside the buffer that was read, but
    // its last bytes now belong to the next segment, not to the EXIF block.
    function jpegWithShortApp1(cut) {
        const bytes = buildJpegWithOrientation(6);
        const view = new DataView(bytes.buffer);
        view.setUint16(4, view.getUint16(4, false) - cut, false);
        return concatBytes([bytes.slice(0, bytes.length - cut), new Uint8Array([0xff, 0xda]), bytes.slice(bytes.length - cut)]);
    }

    const malformed = {
        'count 2, values [6, 1]': buildJpegWithOrientation(6, true, { count: 2, second: 1 }),
        'count 2, big-endian': buildJpegWithOrientation(6, false, { count: 2, second: 1 }),
        'count 0': buildJpegWithOrientation(6, true, { count: 0 }),
        'type LONG': buildJpegWithOrientation(6, true, { type: 4 }),
        'type SSHORT': buildJpegWithOrientation(6, true, { type: 8 }),
        'IFD0 inside the TIFF header': buildJpegWithOrientation(6, true, { ifd0Offset: 4 }),
        'Orientation entry running past the APP1 segment': jpegWithShortApp1(6),
        'PNG eXIf with count 2': buildPngWithOrientation(6, true, { count: 2, second: 1 }),
    };
    for (const [label, bytes] of Object.entries(malformed)) {
        const type = label.startsWith('PNG') ? 'image/png' : 'image/jpeg';
        const original = new File([bytes], label.startsWith('PNG') ? 'photo.png' : 'photo.jpg', { type });
        const result = await normalizeOrientationWithResult(original);
        assert.deepEqual(
            { file: result.file === original, status: result.status, reason: result.reason, changed: result.changed },
            { file: true, status: 'failed', reason: 'exif-unreadable', changed: false },
            label,
        );
    }
    assert.equal(decodes, 0, 'a malformed Orientation entry must never trigger a re-encode');

    // The control: the same builders, left well-formed, are read and corrected.
    for (const [label, original] of [
        ['JPEG', new File([buildJpegWithOrientation(6)], 'photo.jpg', { type: 'image/jpeg' })],
        ['JPEG big-endian', new File([buildJpegWithOrientation(6, false)], 'photo.jpg', { type: 'image/jpeg' })],
        ['PNG', new File([buildPngWithOrientation(6)], 'photo.png', { type: 'image/png' })],
    ]) {
        const result = await normalizeOrientationWithResult(original);
        assert.deepEqual(
            { status: result.status, orientation: result.orientation, changed: result.changed },
            { status: 'normalized', orientation: 6, changed: true },
            label,
        );
    }
    assert.equal(decodes, 3);
});

test('normalizeOrientationWithResult reports failed when the browser cannot decode the source at all', async (t) => {
    installFakeDocument('UNUSED');
    // Chromium/Firefox decoding a HEIC: createImageBitmap throws, and there
    // is no <img> fallback that can read it either.
    globalThis.createImageBitmap = async () => { throw new Error('unsupported format'); };
    t.after(uninstallFakeDom);

    const original = new File(['HEIC-BYTES'], 'IMG_0003.heic', { type: 'image/heic' });
    const result = await normalizeOrientationWithResult(original);

    assert.equal(result.status, 'failed', 'a HEIC that silently stayed HEIC must be reported, not passed off as fine');
    assert.equal(result.reason, 'decode-failed');
    assert.equal(result.file, original);
    assert.equal(result.changed, false);
});

test('normalizeOrientationWithResult reports unsupported when there is no canvas to normalize with', async () => {
    const file = new File([buildJpegWithOrientation(6)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await normalizeOrientationWithResult(file);

    assert.equal(result.status, 'unsupported');
    assert.equal(result.reason, 'no-canvas');
    assert.equal(result.file, file);
});

test('normalizeOrientationWithResult reports deliberately untouched files as skipped', async (t) => {
    installFakeDocument('UNUSED');
    globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
    t.after(uninstallFakeDom);

    const gif = await normalizeOrientationWithResult(new File(['GIF89a'], 'anim.gif', { type: 'image/gif' }));
    assert.deepEqual({ status: gif.status, reason: gif.reason }, { status: 'skipped', reason: 'animated-or-vector' });

    const svg = await normalizeOrientationWithResult(new File(['<svg/>'], 'icon.svg', { type: 'image/svg+xml' }));
    assert.deepEqual({ status: svg.status, reason: svg.reason }, { status: 'skipped', reason: 'animated-or-vector' });

    const pdf = await normalizeOrientationWithResult(new File(['%PDF'], 'doc.pdf', { type: 'application/pdf' }));
    assert.deepEqual({ status: pdf.status, reason: pdf.reason }, { status: 'skipped', reason: 'unsupported-format' });

    const once = await normalizeOrientationWithResult(new File([buildJpegWithOrientation(6)], 'a.jpg', { type: 'image/jpeg' }));
    const twice = await normalizeOrientationWithResult(once.file);
    assert.deepEqual({ status: twice.status, reason: twice.reason }, { status: 'skipped', reason: 'already-normalized' });
});

test('normalizeOrientation returns just the file that normalizeOrientationWithResult reports', async (t) => {
    installFakeDocument('NORMALIZED');
    globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
    t.after(uninstallFakeDom);

    const original = new File([buildJpegWithOrientation(6)], 'photo.jpg', { type: 'image/jpeg' });
    const file = await normalizeOrientation(original);
    const result = await normalizeOrientationWithResult(original);

    assert.equal(file.name, result.file.name);
    assert.equal(file.type, result.file.type);
    assert.equal(await arrayBufferToString(file), await arrayBufferToString(result.file));
});
