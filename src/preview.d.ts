import type { NormalizeResult } from './orientation.js';

/** What to do with the <input> when validate() rejects the newly selected file. */
export type InvalidSelectionMode =
    /** Put the last accepted file back. Degrades to 'clear' with nothing accepted yet. */
    | 'restore'
    /** Empty the input, so a rejected file can never be submitted. */
    | 'clear'
    /** Leave the rejected file in the input; your code must block the upload. */
    | 'keep';

export interface InvalidSelectionMeta {
    /** What was actually carried out — 'keep' when the input was left as-is. */
    action: InvalidSelectionMode;
    restoredFile: File | null;
    /** False when this browser doesn't allow replacing a FileList. */
    inputUpdated: boolean;
}

export interface PreviewChangeMeta {
    /** True when input.files[0] now holds the normalized file too. */
    filesSynced: boolean;
    /** What normalizeOrientation() actually did to the file. */
    normalization: NormalizeResult;
}

export interface AttachImagePreviewOptions {
    validate?: (file: File) => boolean;
    onInvalid?: (file: File, meta: InvalidSelectionMeta) => void;
    onChange?: (file: File, meta: PreviewChangeMeta) => void;
    /** Defaults to 'restore'. */
    invalidSelection?: InvalidSelectionMode;
    /** JPEG/PNG re-encode quality, 0-1. */
    quality?: number;
}

/** Reads a File/Blob as a data: URL. */
export function readFileAsDataURL(file: Blob): Promise<string>;

/**
 * Replaces an <input type="file">'s FileList with a single file, or empties
 * it when `file` is null/omitted. Returns whether the swap succeeded.
 */
export function syncInputFiles(inputEl: HTMLInputElement, file?: File | null): boolean;

/**
 * Wires an <input type="file"> to an <img> preview showing the same,
 * orientation-corrected file that will be uploaded. Returns a detach function.
 */
export function attachImagePreview(
    inputEl: HTMLInputElement,
    imgEl: HTMLImageElement,
    options?: AttachImagePreviewOptions,
): () => void;
