import * as React from "react";
import type { FieldRendererProps, FieldRenderers } from "@honocube/core";
import { ImagePickerField } from "./image-picker-field.js";

function MediaFieldRenderer({ name, field, value, onChange, disabled, hasError }: FieldRendererProps): React.JSX.Element {
  const config = field as typeof field & { multiple?: boolean; accept?: string; maxSize?: number };
  return (
    <ImagePickerField
      id={name}
      value={value}
      onChange={onChange}
      multiple={Boolean(config.multiple)}
      accept={config.accept || (field.type === "image" ? "image/*" : undefined)}
      maxSize={config.maxSize}
      disabled={disabled}
      placeholder={field.placeholder}
      hasError={hasError}
    />
  );
}

/**
 * Opt-in renderers for image/media field types:
 * `<FormView fieldRenderers={{ ...mediaFieldRenderers }} />`.
 */
export const mediaFieldRenderers: FieldRenderers = {
  image: MediaFieldRenderer,
  media: MediaFieldRenderer,
};
