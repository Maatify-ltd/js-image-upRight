/** What normalizeOrientationWithResult() did with the file it was given. */
export type NormalizeStatus =
    /** Pixels re-encoded: orientation baked in, format converted if needed. */
    | 'normalized'
    /** The source was read and genuinely needed nothing done. */
    | 'not-needed'
    /** Deliberately left alone (not an image, animated/vector, already normalized). */
    | 'skipped'
    /** This environment has no canvas to normalize with. */
    | 'unsupported'
    /** Correction may have been needed and did not happen — the image may still be rotated. */
    | 'failed';

/** The specific cause behind a {@link NormalizeStatus}. */
export type NormalizeReason =
    | 'reencoded'
    | 'orientation-normal'
    | 'no-exif-orientation'
    | 'already-normalized'
    | 'animated-or-vector'
    | 'unsupported-format'
    | 'not-a-file'
    | 'no-canvas'
    | 'exif-unreadable'
    | 'decode-failed';

export interface NormalizeOptions {
    /** JPEG/PNG re-encode quality, 0-1. Out-of-range values fall back to 0.95. */
    quality?: number;
}

export interface NormalizeResult {
    /** The file to use from here on — normalized, or the original unchanged. */
    file: File;
    /** Whether `file` is a different File than the one passed in. */
    changed: boolean;
    status: NormalizeStatus;
    reason: NormalizeReason;
    /** The EXIF Orientation value (1-8) read from the source, where one was read. */
    orientation: number | null;
}

/**
 * Returns a File with EXIF orientation baked into its pixels and HEIC/HEIF
 * converted to JPEG, or the original file unchanged when there is nothing to
 * do or normalization isn't possible here.
 *
 * Because "nothing to do" and "we couldn't do it" both give the input file
 * back, use {@link normalizeOrientationWithResult} to tell those apart.
 */
export function normalizeOrientation(file: File, options?: NormalizeOptions): Promise<File>;

/** Same as {@link normalizeOrientation}, plus metadata saying what happened. */
export function normalizeOrientationWithResult(file: File, options?: NormalizeOptions): Promise<NormalizeResult>;
