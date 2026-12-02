import { normalizeOrientationWithResult } from './orientation.js';

/**
 * Reads a File/Blob as a data: URL.
 * @param {Blob} file
 * @returns {Promise<string>}
 */
export function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (event) => resolve(event.target.result);
        reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
        reader.readAsDataURL(file);
    });
}

/**
 * Replaces an <input type="file">'s FileList with a single file, so a
 * file produced client-side (e.g. by normalizeOrientation()) becomes what
 * actually gets submitted with the form. Browsers without DataTransfer
 * support (or that restrict assigning `.files`) leave the input untouched —
 * check the return value if your upload path relies on the native form
 * submission rather than sending the file you got from `onChange` directly.
 *
 * @param {HTMLInputElement} inputEl
 * @param {File|null} [file] the file to put in the input, or null/omitted to
 *   empty the input's selection entirely.
 * @returns {boolean} whether the swap succeeded
 */
export function syncInputFiles(inputEl, file) {
    if (typeof DataTransfer === 'undefined') return false;
    try {
        const transfer = new DataTransfer();
        if (file) transfer.items.add(file);
        inputEl.files = transfer.files;
        return true;
    } catch {
        return false;
    }
}

/**
 * Decides what the <input> should hold after `validate()` rejected the newly
 * selected file. Without this the input keeps the rejected file: the preview
 * would still show the previously accepted image while a plain form submit
 * would send the rejected one — exactly the preview/upload mismatch this
 * module exists to prevent.
 *
 * @param {HTMLInputElement} input
 * @param {'restore'|'clear'|'keep'} mode
 * @param {File|null} lastAcceptedFile
 * @returns {{ action: 'restore'|'clear'|'keep', restoredFile: File|null, inputUpdated: boolean }}
 *   the action actually carried out — 'keep' when the input was left as-is,
 *   either because that was asked for or because this browser doesn't allow
 *   replacing a FileList (`inputUpdated: false`).
 */
function resolveInvalidSelection(input, mode, lastAcceptedFile) {
    if (mode === 'keep') return { action: 'keep', restoredFile: null, inputUpdated: false };

    // 'restore' degrades to 'clear' when nothing was ever accepted — there
    // is no earlier selection to put back.
    const fileToRestore = mode === 'restore' ? lastAcceptedFile : null;
    const inputUpdated = syncInputFiles(input, fileToRestore);
    if (!inputUpdated) return { action: 'keep', restoredFile: null, inputUpdated: false };

    return {
        action: fileToRestore ? 'restore' : 'clear',
        restoredFile: fileToRestore,
        inputUpdated: true,
    };
}

/**
 * Wires an <input type="file"> to an <img> preview that always shows the
 * same, orientation-corrected file that will end up being uploaded —
 * instead of the raw file, which browsers can't even decode for HEIC/HEIF,
 * and which may still need an EXIF rotation applied.
 *
 * Every invocation of the `change` handler invalidates any earlier one still
 * in flight — regardless of how it concludes (no file, a rejected file, or a
 * normalized one) — so a slow normalization for a since-superseded selection
 * can never land after the fact and overwrite a newer or reverted selection.
 *
 * When `validate()` rejects a selection, the input is put back in a state
 * that matches the preview — see `invalidSelection`. A selection the user
 * empties themselves (cancelling the file dialog in a browser that clears
 * the input) is left alone: the preview keeps showing the last accepted
 * image, and the input holds nothing.
 *
 * @param {HTMLInputElement} inputEl
 * @param {HTMLImageElement} imgEl
 * @param {{
 *   validate?: (file: File) => boolean,
 *   onInvalid?: (file: File, meta: { action: 'restore'|'clear'|'keep', restoredFile: File|null, inputUpdated: boolean }) => void,
 *   onChange?: (file: File, meta: { filesSynced: boolean, normalization: import('./orientation.js').NormalizeResult }) => void,
 *   invalidSelection?: 'restore'|'clear'|'keep',
 *   quality?: number,
 * }} [options] `invalidSelection` picks what happens to a rejected selection:
 *   - `'restore'` (default) puts the last accepted file back into the input,
 *     so the input and the preview agree again. With nothing accepted yet it
 *     empties the input, same as `'clear'`.
 *   - `'clear'` empties the input, so a rejected file can never be submitted.
 *   - `'keep'` leaves the rejected file in the input — the pre-0.2.0
 *     behavior; your own code is then responsible for blocking the upload.
 * @returns {() => void} detach function; removes the wired listener and
 *   releases the current preview's object URL, if any.
 */
export function attachImagePreview(inputEl, imgEl, options = {}) {
    let requestId = 0;
    let currentObjectUrl = null;
    let lastAcceptedFile = null;

    const invalidSelectionMode = options.invalidSelection === 'keep' || options.invalidSelection === 'clear'
        ? options.invalidSelection
        : 'restore';

    function releaseCurrentObjectUrl() {
        if (currentObjectUrl) {
            URL.revokeObjectURL(currentObjectUrl);
            currentObjectUrl = null;
        }
    }

    const handleChange = async (event) => {
        // Bumped unconditionally, before any validation or early return, so
        // *every* selection — including an empty or rejected one — retires
        // whatever selection came before it, not just a successful one.
        const thisRequestId = ++requestId;

        const input = event.target;
        const selectedFile = input.files && input.files[0];
        if (!selectedFile) return;

        if (typeof options.validate === 'function' && !options.validate(selectedFile)) {
            const outcome = resolveInvalidSelection(input, invalidSelectionMode, lastAcceptedFile);
            if (typeof options.onInvalid === 'function') options.onInvalid(selectedFile, outcome);
            return;
        }

        const normalization = await normalizeOrientationWithResult(selectedFile, { quality: options.quality });
        if (thisRequestId !== requestId) return;
        const normalized = normalization.file;

        const filesSynced = syncInputFiles(input, normalized);

        // Prefer an object URL over a data: URL for the preview — a data:
        // URL holds the entire base64-encoded image as a JS string, which
        // for a large photo is meaningfully more memory than a lightweight
        // object URL the browser manages for us.
        const supportsObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
        let previewSrc = null;
        if (supportsObjectUrl) {
            try {
                previewSrc = URL.createObjectURL(normalized);
            } catch {
                previewSrc = null;
            }
        }
        if (previewSrc === null) {
            try {
                previewSrc = await readFileAsDataURL(normalized);
            } catch {
                return;
            }
            if (thisRequestId !== requestId) return;
        }

        releaseCurrentObjectUrl();
        currentObjectUrl = supportsObjectUrl ? previewSrc : null;
        imgEl.src = previewSrc;
        lastAcceptedFile = normalized;

        if (typeof options.onChange === 'function') options.onChange(normalized, { filesSynced, normalization });
    };

    inputEl.addEventListener('change', handleChange);

    return function detach() {
        requestId += 1; // invalidate any selection still normalizing
        inputEl.removeEventListener('change', handleChange);
        releaseCurrentObjectUrl();
    };
}
