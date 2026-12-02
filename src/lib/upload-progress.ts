/**
 * Uploads with a real progress bar: a Supabase signed upload URL and an XHR,
 * which reports bytes as they leave — the SDK's upload() reports nothing
 * until the whole file is up.
 */

// iOS hands us files with an EMPTY type for a lot of camera-roll videos
// (.MOV / HEVC especially), and some Android pickers do the same. Filtering
// on file.type alone silently discarded everything the model picked, which
// made the upload page look frozen. Fall back to the extension, and when in
// doubt keep the file — the picker's `accept` already constrains it.
const MEDIA_EXT_MIME: Record<string, string> = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  webm: "video/webm",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  heic: "image/heic",
  heif: "image/heif",
  webp: "image/webp",
  gif: "image/gif",
};

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function isMediaFile(f: File): boolean {
  if (f.type.startsWith("video/") || f.type.startsWith("image/")) return true;
  // Unknown/empty type → trust the extension, and accept if we can't tell.
  if (!f.type) return true;
  return !!MEDIA_EXT_MIME[extOf(f.name)];
}

/** Best-effort MIME so the vault/editing views can tell video from image. */
export function resolveMime(f: File): string {
  if (f.type) return f.type;
  return MEDIA_EXT_MIME[extOf(f.name)] ?? "application/octet-stream";
}

/**
 * PUT a file to a Supabase signed upload URL via XHR so we get real byte
 * progress — the SDK's upload() gives us nothing to show, which is what made
 * a multi-minute upload look like a frozen spinner.
 */
export function putWithProgress(
  signedUrl: string,
  file: File,
  mime: string,
  onProgress: (loadedBytes: number) => void,
  onStart?: (xhr: XMLHttpRequest) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    onStart?.(xhr);
    xhr.open("PUT", signedUrl, true);
    xhr.setRequestHeader("content-type", mime);
    xhr.setRequestHeader("x-upsert", "true");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(file.size);
        resolve();
      } else {
        reject(new Error(`upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("network error during upload"));
    xhr.ontimeout = () => reject(new Error("upload timed out"));
    xhr.onabort = () => reject(new Error("removed"));
    xhr.send(file);
  });
}
