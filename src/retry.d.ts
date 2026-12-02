export interface LoadImageWithRetryOptions {
    /** Delays in ms before each successive retry. Defaults to [700, 1500, 3000]. */
    delays?: number[];
    /** Called once every retry has been exhausted. */
    onGiveUp?: () => void;
}

/**
 * Points `imgEl` at `src`, reloading the exact same URL a few times with a
 * growing delay if it fails — for a signed URL that briefly 404s right after
 * upload.
 */
export function loadImageWithRetry(imgEl: HTMLImageElement, src: string, options?: LoadImageWithRetryOptions): void;

/** Cancels any retry in flight for `imgEl`. Safe to call when nothing is pending. */
export function cancelImageRetry(imgEl: HTMLImageElement): void;
