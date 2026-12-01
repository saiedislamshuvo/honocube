/**
 * Documents domain pack — print layouts (invoice / packing-slip / receipt),
 * the PDF engine's document export, and print/PDF dialogs.
 * (RFC 0003 Phase 5.1 — domain pack, not framework.)
 */

export { PrintDocument } from "./print-document.js";
export { PrintDocumentDialog } from "./print-document-dialog.js";
export { PdfPreviewDialog } from "./pdf-preview-dialog.js";
export { ExportPdfButton } from "./export-pdf-button.js";
export * from "./pdf-engine.js";
export type {
  PaperSize,
  PrintOrientation,
  PrintDocumentLayout,
  PrintCompanyInfo,
  PrintCustomerInfo,
  PrintDocumentItem,
  PrintDocumentTotal,
  PrintDocumentProps,
  PrintDocumentDialogProps,
  PdfPaperSize,
  PdfOrientation,
  PdfFont,
  PdfRgbColor,
  PdfMargin,
  PdfTableColumn,
  PdfTableOptions,
  PdfDocumentOptions,
  ExportPdfButtonProps,
  PdfPreviewDialogProps,
} from "../types.js";
