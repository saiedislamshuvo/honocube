/**
 * @honocube/ui/extras — opt-in chart and barcode/QR components beyond
 * the unopinionated shadcn primitives. Separate subpath import so the
 * primitives entry stays lean; nothing in core/app imports this.
 */

export {
  LineChart,
  AreaChart,
  BarChart,
  DonutChart,
  Sparkline,
  ChartLegend,
  DEFAULT_CHART_COLORS,
} from "./components/charts.js";
export type {
  ChartSeries,
  ChartDataPoint,
  BaseChartProps,
  LineChartProps,
  AreaChartProps,
  BarChartProps,
  PieChartItem,
  DonutChartProps,
  SparklineProps,
} from "@honocube/contracts";

export { Barcode, type BarcodeProps, type BarcodeFormat } from "./components/barcode.js";
export { QRCode, type QRCodeProps, type QRCodeImageSettings, type QrErrorCorrectionLevel } from "./components/qr-code.js";
export { encodeBarcode, type EncodedBarcode } from "./lib/barcode-encoder.js";
export { encodeQRCode, type QrMatrix } from "./lib/qrcode-encoder.js";
export { useBarcodeScanner, playScanBeep } from "./lib/use-barcode-scanner.js";
export { BarcodeCameraScanner } from "./components/barcode-camera-scanner.js";
export { BarcodeScannerDialog } from "./components/barcode-scanner-dialog.js";
export type { BarcodeScannerOptions, BarcodeCameraScannerProps, BarcodeScannerDialogProps } from "@honocube/contracts";

// Chart cards and barcode/QR form fields (moved out of @honocube/app in
// the plugin UI split: charts/scanner are opt-in, not core/app).
export { MetricCard, AnalyticsChartCard } from "./components/analytics-cards.js";
export { BarcodeField } from "./components/barcode-field.js";
export { QRCodeField } from "./components/qr-code-field.js";
export { scannerFieldRenderers } from "./components/field-renderers.js";

export type {
  BarcodeFieldProps,
  QRCodeFieldProps,
  MetricCardProps,
  AnalyticsChartCardProps,
  FieldRendererProps,
  FieldRenderer,
  FieldRenderers,
} from "./types.js";
