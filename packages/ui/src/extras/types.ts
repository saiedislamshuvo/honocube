import type React from "react";

/**
 * Prop types for the opt-in extras components. These live with the
 * components (not in @honocube/core, which is headless, and not in
 * @honocube/app, which must not hard-depend on extras).
 */

export interface BarcodeFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  format?: "code128" | "code39" | "ean13" | "upca";
  displayValue?: boolean;
  width?: number;
  height?: number;
  hasError?: boolean;
  className?: string;
  showScanner?: boolean;
}

export interface QRCodeFieldProps {
  id?: string;
  name?: string;
  value?: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  size?: number;
  level?: "L" | "M" | "Q" | "H";
  includeMargin?: boolean;
  hasError?: boolean;
  className?: string;
  showScanner?: boolean;
}

export interface MetricCardProps {
  title: string;
  value: string | number;
  subtitle?: string;
  trend?: {
    value: number | string;
    direction: "up" | "down" | "neutral";
    label?: string;
  };
  sparklineData?: number[];
  sparklineColor?: string;
  icon?: React.ReactNode;
  className?: string;
}

export interface AnalyticsChartCardProps {
  title: string;
  description?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
  timeRange?: string;
  onTimeRangeChange?: (range: string) => void;
  timeRangeOptions?: Array<{ label: string; value: string }>;
  className?: string;
}

/**
 * Structural field-renderer contract, identical in shape to
 * @honocube/app's FieldRendererProps so `scannerFieldRenderers` can be
 * registered in a generic form's `fieldRenderers` map.
 */
export interface FieldRendererProps {
  name: string;
  field: { placeholder?: string; [key: string]: unknown };
  value: any;
  onChange: (value: any) => void;
  disabled?: boolean;
  values?: Record<string, any>;
  hasError?: boolean;
}

export type FieldRenderer = React.ComponentType<FieldRendererProps>;
export type FieldRenderers = Record<string, FieldRenderer>;
