export interface UploadOptions {
    /** HTTP method. Defaults to 'POST'. */
    method?: string;
    headers?: Record<string, string>;
    /** Called as the upload progresses, with a 0-100 percentage. */
    onProgress?: (percent: number, event: ProgressEvent) => void;
    /** Milliseconds before a hung upload is aborted. Omit (or 0) for no timeout. */
    timeout?: number;
}

export interface UploadResponse {
    status: number;
    responseText: string;
}

/** The Error a failed upload rejects with; which field is set says why it failed. */
export interface UploadError extends Error {
    /** Set when the server answered with a non-2xx status. */
    status?: number;
    /** Set alongside `status`. */
    responseText?: string;
    /** True when `abort()` was called. */
    aborted?: boolean;
    /** True when the upload exceeded `options.timeout`. */
    timedOut?: boolean;
}

export interface UploadHandle {
    promise: Promise<UploadResponse>;
    abort: () => void;
}

/**
 * Uploads `body` via XMLHttpRequest, with upload progress and the ability to
 * abort — neither of which `fetch()` offers for the upload direction.
 */
export function uploadWithProgress(url: string, body: FormData | Blob | string, options?: UploadOptions): UploadHandle;
