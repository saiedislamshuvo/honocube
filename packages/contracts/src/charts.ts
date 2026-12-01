/**
 * Chart prop contracts shared by @honocube/ui-extras (components) and the
 * theme-slot vocabulary in core. (RFC 0002 §8 decision 6, Phase 5.)
 */

export interface ChartSeries {
  key: string;
  label?: string;
  color?: string;
  strokeWidth?: number;
}

export type ChartDataPoint = Record<string, unknown>;

export interface BaseChartProps {
  data: ChartDataPoint[];
  indexKey: string;
  series: ChartSeries[];
  width?: number | string;
  height?: number;
  showGrid?: boolean;
  showLegend?: boolean;
  showTooltip?: boolean;
  valueFormatter?: (value: number) => string;
  className?: string;
}

export interface LineChartProps extends BaseChartProps {
  curve?: "linear" | "smooth";
  showDots?: boolean;
}

export interface AreaChartProps extends BaseChartProps {
  curve?: "linear" | "smooth";
  showDots?: boolean;
  gradientOpacity?: number;
  stacked?: boolean;
}

export interface BarChartProps extends BaseChartProps {
  layout?: "vertical" | "horizontal";
  stacked?: boolean;
  radius?: number;
}

export interface PieChartItem {
  label: string;
  value: number;
  color?: string;
}

export interface DonutChartProps {
  data: PieChartItem[];
  innerRadiusRatio?: number;
  width?: number;
  height?: number;
  centerLabel?: string;
  centerValue?: string | number;
  showLegend?: boolean;
  showTooltip?: boolean;
  valueFormatter?: (value: number) => string;
  className?: string;
}

export interface SparklineProps {
  data: number[];
  width?: number | string;
  height?: number;
  color?: string;
  type?: "line" | "area";
  strokeWidth?: number;
  showGradient?: boolean;
  className?: string;
}

