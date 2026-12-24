/**
 * ERP domain-pack prop types (RFC 0003 Phase 5.1-5.4) — domain widget
 * vocabulary, moved out of core's theme-slot contracts.
 */

import type {
  CurrencyDefinition,
  ExchangeRate,
  ConversionResult,
} from "@honocube/contracts";
import type {
  Company,
  MasterDataSyncOptions,
  MasterDataSyncResult,
} from "./org/hierarchy.js";

export type PaperSize = "a4" | "letter" | "legal" | "receipt80mm";

export type PrintOrientation = "portrait" | "landscape";

export type PrintDocumentLayout = "invoice" | "packing-slip" | "receipt" | "general";

export interface PrintCompanyInfo {
  name: string;
  logo?: string;
  address?: string | string[];
  email?: string;
  phone?: string;
  website?: string;
  taxId?: string;
}

export interface PrintCustomerInfo {
  name: string;
  company?: string;
  address?: string | string[];
  email?: string;
  phone?: string;
  taxId?: string;
}

export interface PrintDocumentItem {
  id?: string | number;
  sku?: string;
  description: string;
  quantity: number;
  unitPrice?: number;
  discount?: number | string;
  taxRate?: number;
  amount?: number;
  notes?: string;
  shipped?: boolean | number;
}

export interface PrintDocumentTotal {
  label: string;
  value: number | string;
  isGrandTotal?: boolean;
}

export interface PrintDocumentProps {
  layout?: PrintDocumentLayout;
  paperSize?: PaperSize;
  orientation?: PrintOrientation;
  title?: string;
  documentNumber?: string;
  date?: string | Date;
  dueDate?: string | Date;
  status?: string;
  company: PrintCompanyInfo;
  customer?: PrintCustomerInfo;
  shippingAddress?: PrintCustomerInfo;
  items: PrintDocumentItem[];
  totals?: PrintDocumentTotal[];
  notes?: string;
  terms?: string;
  barcodeOrQrValue?: string;
  signature?: {
    label?: string;
    signatureUrl?: string;
    date?: string | Date;
    signerName?: string;
  };
  className?: string;
  showPrintButton?: boolean;
  onPrint?: () => void;
  showPdfExport?: boolean;
  onExportPdf?: () => void;
}

export interface PrintDocumentDialogProps extends PrintDocumentProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: React.ReactNode;
}

export type PdfPaperSize = "a4" | "letter" | "legal" | "receipt80mm";

export type PdfOrientation = "portrait" | "landscape";

export type PdfFont =
  | "Helvetica"
  | "Helvetica-Bold"
  | "Helvetica-Oblique"
  | "Courier"
  | "Courier-Bold"
  | "Times-Roman"
  | "Times-Bold";

export type PdfRgbColor = [number, number, number];

export interface PdfMargin {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface PdfTableColumn {
  key: string;
  header: string;
  width?: number;
  align?: "left" | "center" | "right";
}

export interface PdfTableOptions {
  title?: string;
  subtitle?: string;
  columns: PdfTableColumn[];
  data: Array<Record<string, unknown>>;
  paperSize?: PdfPaperSize;
  orientation?: PdfOrientation;
  margins?: PdfMargin | number;
  showPageNumbers?: boolean;
  showTimestamp?: boolean;
  /**
   * Optional footer line. Drawn only when provided — honocube ships no
   * branded default footer (RFC 0002 P4).
   */
  footerText?: string;
  filename?: string;
  headerBgColor?: PdfRgbColor;
  headerTextColor?: PdfRgbColor;
  alternateRowColor?: PdfRgbColor;
  borderColor?: PdfRgbColor;
}

export interface PdfDocumentOptions {
  paperSize?: PdfPaperSize;
  orientation?: PdfOrientation;
  margins?: PdfMargin | number;
  metadata?: {
    title?: string;
    author?: string;
    subject?: string;
    keywords?: string;
  };
}

export interface ExportPdfButtonProps {
  onExport?: () => Promise<void> | void;
  filename?: string;
  label?: string;
  variant?: "default" | "secondary" | "outline" | "ghost";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
  disabled?: boolean;
  iconOnly?: boolean;
}

export interface PdfPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pdfDataUri?: string;
  pdfBlob?: Blob;
  filename?: string;
  title?: string;
  trigger?: React.ReactNode;
  onDownload?: () => void;
}

export interface VerificationItem {
  id: string | number;
  barcode: string;
  name: string;
  expectedQuantity: number;
  verifiedQuantity: number;
  sku?: string;
  status?: "pending" | "verified" | "over";
}

export interface ScanVerificationWidgetProps {
  items: VerificationItem[];
  onItemVerified?: (item: VerificationItem, remaining: number) => void;
  onComplete?: () => void;
  title?: string;
  autoFocus?: boolean;
  className?: string;
}

export interface CompanyHierarchyTreeProps {
  companies: Company[];
  activeCompanyId?: string;
  onSelectCompany?: (company: Company) => void;
  onSyncMasterData?: (company: Company) => void;
  className?: string;
}

export interface MasterDataSyncDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sourceCompany?: Company;
  subsidiaries: Company[];
  onSync: (
    options: MasterDataSyncOptions
  ) => Promise<MasterDataSyncResult | void> | MasterDataSyncResult | void;
  isSyncing?: boolean;
  resourceName?: string;
}

export interface CurrencyConverterWidgetProps {
  currencies?: CurrencyDefinition[];
  rates?: ExchangeRate[];
  baseCurrency?: string;
  initialAmount?: number;
  initialFrom?: string;
  initialTo?: string;
  onConvert?: (result: ConversionResult) => void;
  className?: string;
}

export interface ExchangeRateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currencies?: CurrencyDefinition[];
  baseCurrency?: string;
  existingRate?: ExchangeRate;
  onSave?: (rate: { from: string; to: string; rate: number; source?: string }) => void | Promise<void>;
  isSaving?: boolean;
  className?: string;
}

export interface CurrencySettingsViewProps {
  currencies?: CurrencyDefinition[];
  rates?: ExchangeRate[];
  baseCurrency?: string;
  onSetBaseCurrency?: (code: string) => void | Promise<void>;
  onAddCurrency?: (currency: CurrencyDefinition) => void | Promise<void>;
  onToggleCurrency?: (code: string, enabled: boolean) => void | Promise<void>;
  onSaveRate?: (rate: { from: string; to: string; rate: number; source?: string }) => void | Promise<void>;
  onDeleteRate?: (from: string, to: string) => void | Promise<void>;
  className?: string;
}
