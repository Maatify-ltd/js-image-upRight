/**
 * Compile-only check that the shipped .d.ts files describe the real API.
 * Never executed — `npm run test:types` type-checks it under `strict`, so
 * declarations that drift from src/ fail here instead of in someone's app.
 *
 * Deliberately NOT under test/: `node --test` discovers every file beneath a
 * `test/` directory and would run this one, whose `declare const`s have no
 * runtime value at all.
 */
import {
    attachImagePreview,
    cancelImageRetry,
    loadImageWithRetry,
    normalizeOrientation,
    normalizeOrientationWithResult,
    readFileAsDataURL,
    syncInputFiles,
    uploadWithProgress,
} from '../src/index.js';
import type {
    InvalidSelectionMode,
    NormalizeResult,
    NormalizeStatus,
    UploadError,
} from '../src/index.js';

declare const file: File;
declare const input: HTMLInputElement;
declare const img: HTMLImageElement;

// --- orientation ---------------------------------------------------------

const normalized: Promise<File> = normalizeOrientation(file);
void normalizeOrientation(file, { quality: 0.8 });

const result: Promise<NormalizeResult> = normalizeOrientationWithResult(file);

async function reportOutcome(): Promise<string> {
    const { file: out, status, reason, orientation, changed } = await result;
    void out.name;
    void changed;
    void reason;

    // `orientation` is nullable — the compiler must force the null check.
    const degrees: number = orientation ?? 1;
    void degrees;

    // Exhaustive over NormalizeStatus: adding a status without updating the
    // union makes `never` here fail to compile.
    switch (status) {
        case 'normalized': return 'corrected';
        case 'not-needed': return 'already upright';
        case 'skipped': return 'left alone';
        case 'unsupported': return 'no canvas here';
        case 'failed': return 'may still be rotated';
        default: {
            const exhaustive: never = status;
            return exhaustive;
        }
    }
}
void reportOutcome;

// --- preview -------------------------------------------------------------

const detach: () => void = attachImagePreview(input, img, {
    validate: (candidate: File): boolean => candidate.size <= 10 * 1024 * 1024,
    onInvalid: (rejected, meta) => {
        const action: InvalidSelectionMode = meta.action;
        void action;
        void meta.restoredFile?.name;
        void meta.inputUpdated;
        void rejected.name;
    },
    onChange: (accepted, meta) => {
        void accepted.type;
        void meta.filesSynced;
        // The normalization result must be reachable through onChange.
        const status: NormalizeStatus = meta.normalization.status;
        void status;
    },
    invalidSelection: 'clear',
    quality: 0.9,
});
detach();

// `onInvalid` must still accept a one-parameter callback.
void attachImagePreview(input, img, { onInvalid: (rejected: File) => void rejected.name });

const swapped: boolean = syncInputFiles(input, file);
void swapped;
void syncInputFiles(input, null); // null clears the selection
void syncInputFiles(input); // omitted clears it too

const dataUrl: Promise<string> = readFileAsDataURL(file);
void dataUrl;

// --- retry ---------------------------------------------------------------

loadImageWithRetry(img, 'https://example.com/signed.jpg');
loadImageWithRetry(img, 'https://example.com/signed.jpg', {
    delays: [500, 1000],
    onGiveUp: () => undefined,
});
cancelImageRetry(img);

// --- upload --------------------------------------------------------------

const { promise, abort } = uploadWithProgress('/api/upload', new FormData(), {
    method: 'PUT',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
    onProgress: (percent: number, event: ProgressEvent) => {
        void percent;
        void event.lengthComputable;
    },
    timeout: 30_000,
});
abort();

async function consume(): Promise<void> {
    try {
        const { status, responseText } = await promise;
        void status;
        void responseText;
    } catch (caught) {
        const error = caught as UploadError;
        if (error.aborted) return;
        if (error.timedOut) return;
        void error.status;
        void error.responseText;
        void error.message; // still an Error
    }
}
void consume;

void uploadWithProgress('/api/upload', new Blob(['x']));
void uploadWithProgress('/api/upload', 'raw body');
