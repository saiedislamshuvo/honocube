import * as React from "react";
import type { FieldRendererProps, FieldRenderers } from "@honocube/core";
import { BarcodeField } from "./barcode-field.js";
import { QRCodeField } from "./qr-code-field.js";

function BarcodeFieldRenderer({ name, field, value, onChange, disabled, hasError }: FieldRendererProps): React.JSX.Element {
  const config = field as typeof field & { format?: any; displayValue?: boolean; width?: number; height?: number };
  return (
    <BarcodeField
      id={name}
      name={name}
      value={value}
      onChange={onChange}
      disabled={disabled}
      placeholder={field.placeholder}
      format={config.format}
      displayValue={config.displayValue}
      width={config.width}
      height={config.height}
      hasError={hasError}
    />
  );
}

function QRCodeFieldRenderer({ name, field, value, onChange, disabled, hasError }: FieldRendererProps): React.JSX.Element {
  const config = field as typeof field & { size?: number; level?: any; includeMargin?: boolean };
  return (
    <QRCodeField
      id={name}
      name={name}
      value={value}
      onChange={onChange}
      disabled={disabled}
      placeholder={field.placeholder}
      size={config.size}
      level={config.level}
      includeMargin={config.includeMargin}
      hasError={hasError}
    />
  );
}

/**
 * Opt-in renderers for barcode/qrcode field types:
 * `<FormView fieldRenderers={{ ...scannerFieldRenderers }} />`.
 */
export const scannerFieldRenderers: FieldRenderers = {
  barcode: BarcodeFieldRenderer,
  qrcode: QRCodeFieldRenderer,
};
