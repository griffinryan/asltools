/** Classifies why microphone access failed, so callers can show an actionable message. */
export type MicErrorReason =
  | 'permission-denied'
  | 'no-device'
  | 'not-readable'
  | 'insecure-context'
  | 'unknown';

export class MicPermissionError extends Error {
  readonly reason: MicErrorReason;

  constructor(reason: MicErrorReason, cause?: unknown) {
    super(`Microphone access failed: ${reason}`);
    this.name = 'MicPermissionError';
    this.reason = reason;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export function classifyMicError(err: unknown): MicErrorReason {
  if (err instanceof MicPermissionError) return err.reason;
  const name = err instanceof DOMException ? err.name : undefined;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission-denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'no-device';
    case 'NotReadableError':
    case 'AbortError':
      return 'not-readable';
    default:
      return 'unknown';
  }
}

/**
 * Requests a microphone-only media stream, classifying any failure into a
 * {@link MicErrorReason} and rethrowing as a {@link MicPermissionError}.
 */
export async function requestMicrophone(
  constraints: MediaTrackConstraints | boolean = true
): Promise<MediaStream> {
  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new MicPermissionError('insecure-context');
    }
    return await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
  } catch (err) {
    const reason = classifyMicError(err);
    console.error(`Microphone request failed (${reason})`, err);
    throw err instanceof MicPermissionError ? err : new MicPermissionError(reason, err);
  }
}

export function describeMicError(reason: MicErrorReason): string {
  switch (reason) {
    case 'permission-denied':
      return "Microphone permission denied. Allow mic access in your browser's site settings and restart.";
    case 'no-device':
      return 'No microphone detected. Connect a microphone and restart.';
    case 'not-readable':
      return 'Microphone is in use by another app or unavailable. Close other apps using it and retry.';
    case 'insecure-context':
      return 'Microphone requires HTTPS or localhost. Serve the app over a secure origin.';
    default:
      return 'Microphone failed to start for an unknown reason. Check the browser console.';
  }
}
