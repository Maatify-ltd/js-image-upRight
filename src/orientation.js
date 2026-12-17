/**
 * EXIF orientation correction and HEIC/HEIF -> JPEG conversion.
 *
 * Phones (iPhones especially) frequently save a photo in its raw sensor
 * orientation and record the correct display orientation in the EXIF
 * `Orientation` tag instead of rotating the pixels. Most server-side image
 * pipelines (plain GD conversion, for example) ignore that tag and strip it
 * when re-encoding, so the photo ends up stored sideways or upside down.
 *
 * normalizeOrientation() fixes this on the client, before the file ever
 * leaves the browser: it decodes the image respecting EXIF orientation,
 * redraws it onto a canvas (which bakes the correct orientation into the
 * pixels and drops the now-redundant EXIF tag), and returns a new File.
 * HEIC/HEIF files are converted to JPEG in the same pass wherever the
 * browser can decode HEIC at all (this is not every browser — see
 * viaImageElement() below) — it is a best-effort conversion, not a
 * guarantee. A browser that can't decode the source format at all gets the
 * original file back unchanged; use normalizeOrientationWithResult() (or
 * check the result's `type`/`name`) if your code needs to know whether
 * conversion actually happened.
 *
 * For JPEG and PNG (the formats that don't need a format conversion),
 * the file's EXIF `Orientation` tag is checked first: a file with no EXIF
 * data at all (most screenshots and already-processed images) or an
 * orientation of 1 is returned unchanged, skipping the lossy canvas
 * re-encode entirely. Only the leading bytes of the file are read for that
 * check (see readExifOrientation) — a 40 MB photo never gets pulled into
 * memory in full just to find out it needs nothing done to it.
 *
 * ## Scope: still images only
 *
 * This library normalizes a *single frame*. Animated and vector formats are
 * deliberately left untouched rather than silently flattened: GIF and SVG
 * are returned as-is (see isNormalizableImage).
 *
 * The one case this cannot detect is an *animated* WebP or AVIF: it arrives
 * declared as plain `image/webp` / `image/avif`, and the canvas pipeline
 * below re-encodes whatever single frame the browser decoded — so an
 * animated WebP comes back as a one-frame JPEG. If your input can include
 * animated WebP/AVIF, filter it out before calling (e.g. in
 * attachImagePreview()'s `validate`).
 *
 * ## Transparency is lost when the target is JPEG
 *
 * Everything that isn't PNG re-encodes to JPEG (see targetTypeFor), and
 * JPEG has no alpha channel. A WebP, AVIF or HEIC source with transparent
 * areas therefore loses them: the canvas is transparent black before the
 * image is drawn onto it, so those pixels encode as **black**, not white,
 * in the resulting JPEG. PNG sources keep their alpha (PNG stays PNG).
 */

/**
 * Some environments (certain Android browsers in particular) report an
 * empty `file.type` for a real HEIC/HEIF photo. Falls back to the filename
 * extension in that case only — a declared MIME type always wins, since an
 * extension alone is never proof of the actual format.
 *
 * @param {File|Blob} file
 * @returns {string} a lowercase `image/...` MIME type, or '' if unknown.
 */
function resolveImageType(file) {
    const declared = String(file.type || '').toLowerCase();
    if (declared) return declared;

    const name = String(file.name || '').toLowerCase();
    if (/\.png$/.test(name)) return 'image/png';
    if (/\.(heic|heif)$/.test(name)) return 'image/heic';
    if (/\.(jpe?g)$/.test(name)) return 'image/jpeg';
    if (/\.webp$/.test(name)) return 'image/webp';
    if (/\.bmp$/.test(name)) return 'image/bmp';
    if (/\.avif$/.test(name)) return 'image/avif';
    if (/\.gif$/.test(name)) return 'image/gif';
    if (/\.svg$/.test(name)) return 'image/svg+xml';
    return '';
}

/**
 * @param {string} type a resolved `image/...` MIME type (see resolveImageType)
 * @returns {boolean} true if this looks like a still raster image worth
 *   normalizing. Note that an *animated* WebP/AVIF is indistinguishable from
 *   a still one by MIME type alone, so it passes this check and gets
 *   flattened to its first frame — see the module docblock.
 */
function isNormalizableImage(type) {
    if (!type || !type.startsWith('image/')) return false;
    // SVG has no pixel orientation to fix, and re-rasterizing a GIF would
    // destroy its animation — leave both untouched.
    if (type === 'image/svg+xml' || type === 'image/gif') return false;
    return true;
}

/**
 * @param {string} type original (or extension-inferred) MIME type
 * @returns {string} the MIME type to re-encode to (PNG stays PNG; everything
 *   else, including HEIC/HEIF, becomes JPEG, since that's universally
 *   displayable and most source photos are already lossy). JPEG has no alpha
 *   channel, so a transparent WebP/AVIF/HEIC loses its transparency here —
 *   see the module docblock.
 */
function targetTypeFor(type) {
    return type === 'image/png' ? 'image/png' : 'image/jpeg';
}

/**
 * Builds the output filename from `targetType`, not from the original
 * extension: canvas.toBlob() always re-encodes to `targetType` regardless of
 * what the source file was named, so e.g. a `.webp` source re-encoded to
 * JPEG must end up named `.jpg` — otherwise the extension would lie about
 * the actual file content.
 */
function targetNameFor(file, targetType) {
    const extension = targetType === 'image/png' ? '.png' : '.jpg';
    const originalName = file.name || 'image';
    const baseName = originalName.replace(/\.[^./\\]+$/, '');
    return (baseName || 'image') + extension;
}

/*
 * The three outcomes a metadata walk below can produce. Keeping "there is
 * genuinely no Orientation tag here" distinct from "these bytes don't parse"
 * is what lets normalizeOrientationWithResult() report `not-needed` versus
 * `failed` honestly, instead of reporting both as "nothing to do".
 */

/** @returns {{ orientation: number|null }} a definitive answer: the tag's value, or null if the file genuinely has none. */
function found(orientation) {
    return { orientation };
}

/** @returns {{ unreadable: true }} these bytes aren't a valid structure of this format. */
function unreadable() {
    return { unreadable: true };
}

/**
 * @param {number} need total bytes from the start of the file needed to get past where the walk stopped.
 * @returns {{ need: number }} the walk ran out of bytes mid-structure.
 */
function needMore(need) {
    return { need };
}

/** TIFF field type SHORT: an unsigned 16-bit integer, the only type EXIF allows for `Orientation`. */
const TIFF_TYPE_SHORT = 3;

/**
 * Reads the TIFF IFD0 `Orientation` tag (0x0112) of the TIFF block that
 * occupies `[tiffStart, tiffEnd)`: the TIFF header ("II" or "MM" + magic 42)
 * begins at `tiffStart`, and `tiffEnd` is where the enclosing JPEG APP1
 * segment or PNG `eXIf` chunk ends. Callers guarantee that range is fully
 * present in `view`. Every read stays inside it, so an IFD pointing past the
 * block (into the next segment, or the image data) is malformed rather than
 * read from whatever bytes happen to follow.
 *
 * The entry has to be exactly what EXIF defines — type SHORT, count 1, a
 * value from 1 to 8. Anything else is unreadable, never a value to act on:
 * an entry claiming two values (`count: 2`, `[6, 1]`) is not "orientation 6".
 *
 * @param {DataView} view
 * @param {number} tiffStart
 * @param {number} tiffEnd
 * @returns {{ orientation: number|null }|{ unreadable: true }}
 */
function parseTiffOrientation(view, tiffStart, tiffEnd) {
    if (tiffStart + 8 > tiffEnd) return unreadable();

    const byteOrderMarker = view.getUint16(tiffStart, false);
    let littleEndian;
    if (byteOrderMarker === 0x4949) littleEndian = true; // "II"
    else if (byteOrderMarker === 0x4d4d) littleEndian = false; // "MM"
    else return unreadable();

    if (view.getUint16(tiffStart + 2, littleEndian) !== 42) return unreadable();

    // IFD0 cannot start inside the 8-byte header it is announced by.
    const ifd0Offset = view.getUint32(tiffStart + 4, littleEndian);
    if (ifd0Offset < 8) return unreadable();
    const dirStart = tiffStart + ifd0Offset;
    if (dirStart + 2 > tiffEnd) return unreadable();

    // The whole directory has to be inside the block, not just the entries
    // read before Orientation turns up.
    const entryCount = view.getUint16(dirStart, littleEndian);
    if (dirStart + 2 + entryCount * 12 > tiffEnd) return unreadable();

    for (let i = 0; i < entryCount; i++) {
        const entryOffset = dirStart + 2 + i * 12;
        if (view.getUint16(entryOffset, littleEndian) !== 0x0112) continue;

        const type = view.getUint16(entryOffset + 2, littleEndian);
        const count = view.getUint32(entryOffset + 4, littleEndian);
        if (type !== TIFF_TYPE_SHORT || count !== 1) return unreadable();
        // A single SHORT sits left-justified in the 4-byte value field.
        const value = view.getUint16(entryOffset + 8, littleEndian);
        return value >= 1 && value <= 8 ? found(value) : unreadable();
    }
    // A well-formed IFD0 that simply carries no Orientation entry.
    return found(null);
}

/**
 * Finds the EXIF `Orientation` tag in a JPEG's APP1 segment, without
 * parsing any other metadata.
 *
 * @param {DataView} view the leading bytes of the file (possibly not all of it)
 * @returns {{ orientation: number|null }|{ unreadable: true }|{ need: number }}
 */
function findJpegExifOrientation(view) {
    if (view.byteLength < 4) return needMore(4);
    if (view.getUint16(0, false) !== 0xffd8) return unreadable();

    let offset = 2;
    for (;;) {
        if (offset + 2 > view.byteLength) return needMore(offset + 2);

        const marker = view.getUint16(offset, false);
        if ((marker & 0xff00) !== 0xff00) return unreadable();
        // SOI/EOI/start-of-scan: no more metadata markers follow, so the
        // file genuinely carries no EXIF orientation. Checked before the
        // length field below, since these three markers don't carry one —
        // an empty `SOI EOI` JPEG is 4 bytes, not a truncated file.
        if (marker === 0xffd8 || marker === 0xffd9 || marker === 0xffda) return found(null);

        if (offset + 4 > view.byteLength) return needMore(offset + 4);
        const segmentLength = view.getUint16(offset + 2, false);
        if (segmentLength < 2) return unreadable();
        const segmentEnd = offset + 2 + segmentLength;

        if (marker === 0xffe1) {
            if (segmentEnd > view.byteLength) return needMore(segmentEnd);
            const exifHeader = offset + 4;
            const hasExifSignature = exifHeader + 6 <= segmentEnd
                && view.getUint32(exifHeader, false) === 0x45786966 // "Exif"
                && view.getUint16(exifHeader + 4, false) === 0x0000;
            if (hasExifSignature) return parseTiffOrientation(view, exifHeader + 6, segmentEnd);
        }

        offset = segmentEnd;
    }
}

/**
 * Finds the EXIF `Orientation` tag in a PNG's `eXIf` chunk (the chunk
 * always precedes IDAT per the PNG spec, so it's safe to stop looking once
 * image data starts).
 *
 * @param {DataView} view the leading bytes of the file (possibly not all of it)
 * @returns {{ orientation: number|null }|{ unreadable: true }|{ need: number }}
 */
function findPngExifOrientation(view) {
    if (view.byteLength < 8) return needMore(8);

    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let i = 0; i < signature.length; i++) {
        if (view.getUint8(i) !== signature[i]) return unreadable();
    }

    let offset = 8; // past the 8-byte PNG signature
    for (;;) {
        if (offset + 8 > view.byteLength) return needMore(offset + 8);

        const length = view.getUint32(offset, false);
        const type = String.fromCharCode(
            view.getUint8(offset + 4),
            view.getUint8(offset + 5),
            view.getUint8(offset + 6),
            view.getUint8(offset + 7),
        );
        const dataStart = offset + 8;

        if (type === 'eXIf') {
            const dataEnd = dataStart + length;
            if (dataEnd > view.byteLength) return needMore(dataEnd);
            return parseTiffOrientation(view, dataStart, dataEnd);
        }
        // Per the PNG spec eXIf precedes IDAT, so once image data (or the
        // end of the file) starts there is genuinely no orientation tag.
        if (type === 'IDAT' || type === 'IEND') return found(null);

        offset = dataStart + length + 4; // skip chunk data + its trailing CRC
    }
}

/**
 * How much of the file to pull in on the first read. EXIF lives in the first
 * segment/chunk of a well-formed JPEG/PNG, and a JPEG APP1 segment can hold
 * at most 64 KiB, so this covers essentially every real-world photo in one
 * read. Anything unusual just costs an extra, precisely-sized read below —
 * never a full-file load that the walk didn't actually ask for.
 */
const INITIAL_METADATA_BYTES = 64 * 1024;

/**
 * Reads just enough of `file` to determine its EXIF `Orientation` tag.
 * Only the leading bytes are fetched, via file.slice(), growing the read
 * only when the walk reports it stopped mid-structure — so picking a 40 MB
 * photo doesn't mean decoding 40 MB into memory before finding out there's
 * nothing to correct. Only JPEG and PNG are supported (the only formats
 * normalizeOrientation() can skip re-encoding for — see its caller).
 *
 * @param {File} file
 * @param {string} type resolved `image/...` MIME type
 * @returns {Promise<{ orientation: number|null, unreadable: boolean }>}
 *   `unreadable` distinguishes "this file has no orientation tag" (safe to
 *   skip re-encoding) from "we couldn't tell" (the caller still skips —
 *   failing open — but reports it rather than claiming nothing was needed).
 */
async function readExifOrientation(file, type) {
    const walk = type === 'image/jpeg' ? findJpegExifOrientation
        : type === 'image/png' ? findPngExifOrientation
            : null;
    if (!walk) return { orientation: null, unreadable: true };

    const size = typeof file.size === 'number' ? file.size : null;
    // Without slice() (or without a known size) there's no way to read a
    // prefix; fall back to reading the whole file, as this used to always do.
    const canSlice = size !== null && typeof file.slice === 'function';

    try {
        let length = canSlice ? Math.min(INITIAL_METADATA_BYTES, size) : null;
        for (;;) {
            const source = canSlice ? file.slice(0, length) : file;
            const result = walk(new DataView(await source.arrayBuffer()));

            if (result.need === undefined) {
                return {
                    orientation: result.orientation === undefined ? null : result.orientation,
                    unreadable: result.unreadable === true,
                };
            }

            // The walk wants more bytes than we have. If we already hold the
            // whole file, it is simply truncated or malformed.
            if (!canSlice || result.need > size) return { orientation: null, unreadable: true };

            // Grow at least geometrically, so a file full of small metadata
            // chunks costs a handful of reads rather than one per chunk.
            const next = Math.min(size, Math.max(result.need, length * 2));
            if (next <= length) return { orientation: null, unreadable: true };
            length = next;
        }
    } catch {
        return { orientation: null, unreadable: true };
    }
}

function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), type, quality);
    });
}

function buildNormalizedFile(originalFile, blob, targetType) {
    const name = targetNameFor(originalFile, targetType);
    const normalized = new File([blob], name, {
        type: targetType,
        lastModified: Date.now(),
    });
    // Lets a second normalizeOrientation() call (e.g. a caller that both
    // previews and later re-validates before upload) skip re-encoding —
    // re-running canvas.toBlob() on an already-normalized file would just
    // pay for a second lossy JPEG re-compression for no benefit.
    normalized.__orientationNormalized = true;
    return normalized;
}

async function viaCreateImageBitmap(file, targetType, quality) {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d');
        if (!ctx || typeof canvas.toBlob !== 'function') {
            return null;
        }
        ctx.drawImage(bitmap, 0, 0);
        return await canvasToBlob(canvas, targetType, quality);
    } finally {
        if (typeof bitmap.close === 'function') bitmap.close();
    }
}

/**
 * Fallback for browsers without createImageBitmap()'s `imageOrientation`
 * option: decode through a plain <img>, which already applies EXIF
 * orientation when painting (per the CSS `image-orientation: from-image`
 * default most browsers ship), then redraw onto a canvas to bake it in.
 * Most browsers (Chromium, Firefox) cannot decode HEIC/HEIF in an <img> at
 * all, so those files come back unchanged here. Safari is an exception — it
 * decodes HEIC/HEIF natively in both <img> and createImageBitmap() — so HEIC
 * conversion is NOT guaranteed across browsers in general: check the
 * returned file's `type`/`name` (or normalizeOrientationWithResult()'s
 * `status`) if your code needs to know whether conversion actually happened.
 */
function viaImageElement(file, targetType, quality) {
    return new Promise((resolve, reject) => {
        if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof Image === 'undefined') {
            resolve(null);
            return;
        }

        const img = new Image();
        const objectUrl = URL.createObjectURL(file);

        img.onload = () => {
            URL.revokeObjectURL(objectUrl);
            try {
                const canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth;
                canvas.height = img.naturalHeight;
                const ctx = canvas.getContext('2d');
                if (!ctx || typeof canvas.toBlob !== 'function') {
                    resolve(null);
                    return;
                }
                ctx.drawImage(img, 0, 0);
                canvasToBlob(canvas, targetType, quality).then(resolve, reject);
            } catch (err) {
                reject(err);
            }
        };
        img.onerror = () => {
            URL.revokeObjectURL(objectUrl);
            resolve(null);
        };
        img.src = objectUrl;
    });
}

/**
 * @typedef {object} NormalizeResult
 * @property {File} file the file to use from here on — the normalized one
 *   when `status` is 'normalized', otherwise the original, unchanged.
 * @property {boolean} changed whether `file` is a different File than the input.
 * @property {'normalized'|'not-needed'|'skipped'|'unsupported'|'failed'} status
 *   - `normalized`: the pixels were re-encoded; orientation is baked in and
 *     any format conversion to JPEG/PNG happened.
 *   - `not-needed`: the source was read and genuinely needed nothing done.
 *   - `skipped`: deliberately left alone (not an image, an animated/vector
 *     format, or a file this library already normalized).
 *   - `unsupported`: this environment has no canvas to normalize with.
 *   - `failed`: correction may have been needed but could not be applied —
 *     **the image may still be rotated**. This is the case that used to be
 *     silent: a HEIC the browser can't decode, or EXIF bytes that don't parse.
 * @property {string} reason a stable slug detailing `status`: 'reencoded',
 *   'orientation-normal', 'no-exif-orientation', 'already-normalized',
 *   'animated-or-vector', 'unsupported-format', 'not-a-file', 'no-canvas',
 *   'exif-unreadable', 'decode-failed'.
 * @property {number|null} orientation the EXIF `Orientation` value (1-8) read
 *   from the source, or null when none was present or none was read (the
 *   value is only read for JPEG/PNG sources, which need no format change).
 */

/**
 * @param {File} resultFile
 * @param {File} originalFile
 * @returns {NormalizeResult}
 */
function makeResult(resultFile, originalFile, status, reason, orientation = null) {
    return { file: resultFile, changed: resultFile !== originalFile, status, reason, orientation };
}

/**
 * Same as normalizeOrientation(), but returns the resulting file alongside
 * metadata saying what actually happened to it — so an app can tell "the
 * photo was already upright" apart from "we could not correct this photo and
 * it may still be sideways", which normalizeOrientation() alone cannot
 * express (both give you a file back unchanged).
 *
 * @param {File} file
 * @param {{ quality?: number }} [options] JPEG/PNG re-encode quality, 0-1 (default 0.95).
 * @returns {Promise<NormalizeResult>}
 */
export async function normalizeOrientationWithResult(file, options = {}) {
    if (!file || typeof file !== 'object') return makeResult(file, file, 'skipped', 'not-a-file');
    if (file.__orientationNormalized) return makeResult(file, file, 'skipped', 'already-normalized');

    const type = resolveImageType(file);
    if (!isNormalizableImage(type)) {
        const reason = type === 'image/gif' || type === 'image/svg+xml' ? 'animated-or-vector' : 'unsupported-format';
        return makeResult(file, file, 'skipped', reason);
    }
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
        return makeResult(file, file, 'unsupported', 'no-canvas');
    }

    const targetType = targetTypeFor(type);

    // No format conversion needed (JPEG stays JPEG, PNG stays PNG) — check
    // whether there's actually an orientation to fix before paying for a
    // lossy re-encode. A file with no EXIF tag at all (most screenshots and
    // already-processed images) or an explicit orientation of 1 needs none.
    let orientation = null;
    if (targetType === type) {
        const exif = await readExifOrientation(file, type);
        orientation = exif.orientation;
        // Fail open: an unreadable header still gets the original file back,
        // rather than blocking the upload or paying for a re-encode on a
        // file we can't even parse — but say so, instead of passing it off
        // as "nothing needed doing".
        if (exif.unreadable) return makeResult(file, file, 'failed', 'exif-unreadable');
        if (orientation === null) return makeResult(file, file, 'not-needed', 'no-exif-orientation');
        if (orientation === 1) return makeResult(file, file, 'not-needed', 'orientation-normal', 1);
    }

    const quality = typeof options.quality === 'number' && options.quality > 0 && options.quality <= 1
        ? options.quality
        : 0.95;

    if (typeof createImageBitmap === 'function') {
        try {
            const blob = await viaCreateImageBitmap(file, targetType, quality);
            if (blob) return makeResult(buildNormalizedFile(file, blob, targetType), file, 'normalized', 'reencoded', orientation);
        } catch {
            // Falls through to the <img> path below (e.g. a format
            // createImageBitmap itself can't decode in this browser).
        }
    }

    try {
        const blob = await viaImageElement(file, targetType, quality);
        if (blob) return makeResult(buildNormalizedFile(file, blob, targetType), file, 'normalized', 'reencoded', orientation);
    } catch {
        // Give up quietly — the caller gets the original file back below.
    }

    // Neither decode path worked: the browser can't read this format (HEIC
    // outside Safari, most often) or couldn't produce a blob.
    return makeResult(file, file, 'failed', 'decode-failed', orientation);
}

/**
 * Returns a new File with EXIF orientation baked into its pixels and
 * HEIC/HEIF converted to JPEG. Returns the original file unchanged (same
 * reference) whenever there is nothing to do or normalization isn't
 * possible in the current environment — callers can always use the result
 * as a drop-in replacement for the input file.
 *
 * Because "nothing to do" and "we couldn't do it" both give you the input
 * file back, use normalizeOrientationWithResult() when you need to tell
 * those apart (e.g. to warn that a photo may still be sideways).
 *
 * @param {File} file
 * @param {{ quality?: number }} [options] JPEG/PNG re-encode quality, 0-1 (default 0.95).
 * @returns {Promise<File>}
 */
export async function normalizeOrientation(file, options = {}) {
    const result = await normalizeOrientationWithResult(file, options);
    return result.file;
}
