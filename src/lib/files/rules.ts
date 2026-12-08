// The upload rules for client files, shared by the browser (to say "no"
// before sending anything) and the server (which checks again).
//
// The real guard is the storage bucket itself: migration
// 20261208001400_files_screens.sql gives the "org-files" bucket the same size
// limit and the same list of types, so Supabase Storage refuses anything else
// even if someone skips these checks. tests/files-rules.test.ts makes sure
// the two lists stay the same.
//
// No "server-only" here on purpose: the upload box runs in the browser.

// Up to 50 MB per file (the mockup's promise: "Up to 50 MB each").
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

// Allowed file endings and the type each one is stored as. The type comes
// from the ending, not from what the browser guesses, because browsers name
// the same file differently (a .csv can arrive as "application/vnd.ms-excel"
// on Windows). Pictures that can carry scripts (.svg) and programs are left
// out on purpose.
export const ALLOWED_TYPES: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  json: "application/json",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  zip: "application/zip",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
};

// What the file picker offers: ".pdf,.png,...".
export const ACCEPT_ATTRIBUTE = Object.keys(ALLOWED_TYPES).map((ext) => `.${ext}`).join(",");

// The stored type for a file name, or null when its ending is not allowed.
export function mimeFor(fileName: string): string | null {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return null;
  return ALLOWED_TYPES[fileName.slice(dot + 1).toLowerCase()] ?? null;
}

// Why a file cannot be uploaded, or null when it can.
export function uploadProblem(file: { name: string; size: number }): "tooBig" | "badType" | "empty" | null {
  if (!mimeFor(file.name)) return "badType";
  if (file.size <= 0) return "empty";
  if (file.size > MAX_FILE_BYTES) return "tooBig";
  return null;
}

// Where a file goes in the bucket: "<org id>/<random id>/<safe name>".
// The org id comes first because the storage rules read it from there. The
// random folder keeps two files with the same name apart. The name is made
// safe for a storage path (letters, digits, dot, dash, underscore); the real
// name is kept in the files table.
export function storagePathFor(orgId: string, uploadId: string, fileName: string): string {
  const safe = fileName.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").slice(-100).replace(/^[._]+/, "") || "file";
  return `${orgId}/${uploadId}/${safe}`;
}

// The server's check of a path the browser sends back: it must be exactly
// the shape storagePathFor makes, under this organization's folder.
export function isStoragePathFor(orgId: string, path: string): boolean {
  const rest = path.startsWith(`${orgId}/`) ? path.slice(orgId.length + 1) : null;
  return rest !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9-][A-Za-z0-9._-]{0,99}$/.test(rest);
}
