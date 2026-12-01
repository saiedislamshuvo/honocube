/**
 * @honocube/ui-extras — chart and barcode/QR components beyond the
 * unopinionated shadcn primitives. (RFC 0002 §8 decision 6: extracted from
 * @honocube/ui; delegation to Recharts/qrcode is the eventual P3 end state.)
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
