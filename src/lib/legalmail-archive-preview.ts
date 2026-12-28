/**
 * Local, read-only preview for rebuilding the LegalMail inbox and archive workflows.
 * It never re-enables the full judicial Box or its court-facing operations.
 */
export function legalMailArchivePreviewEnabled() {
  return process.env.NODE_ENV === "development" && process.env.LEGALOS_LEGALMAIL_ARCHIVE_PREVIEW === "1";
}
