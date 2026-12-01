/**
 * Generic barcode scanner contracts (camera/keyboard-wedge hardware), shared
 * by @honocube/ui-extras and the theme-slot vocabulary.
 */

export interface BarcodeScannerOptions {
  onScan: (barcode: string) => void;
  enabled?: boolean;
  minLength?: number;
  maxIntervalMs?: number;
  preventDefault?: boolean;
  sound?: boolean;
}

export interface BarcodeCameraScannerProps {
  onScan: (barcode: string) => void;
  onError?: (error: Error) => void;
  facingMode?: "environment" | "user";
  torch?: boolean;
  aspectRatio?: number;
  className?: string;
}

export interface BarcodeScannerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onScan: (barcode: string) => void;
  title?: string;
  description?: string;
  // Render slot — typed as any so contracts stays dependency-free.
  trigger?: any;
  formats?: string[];
}

