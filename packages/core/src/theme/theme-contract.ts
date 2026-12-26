import type React from "react";
import type { ThemeMode, ColorPreset } from "../config/app-types.js";

/**
 * Component slots that can be customized or replaced by a theme.
 * Core is headless: slots are untyped component slots here; the
 * typed slot vocabulary (shell/view prop types) lives in
 * @honocube/app, which can parameterize HonoCubeTheme<AppThemeComponents>.
 */
export interface ThemeComponents {
  Shell?: React.ComponentType<any>;
  Sidebar?: React.ComponentType<any>;
  Topbar?: React.ComponentType<any>;
  Dashboard?: React.ComponentType<any>;
  Page?: React.ComponentType<any>;
  views?: Record<string, React.ComponentType<any>>;
  fields?: Record<string, React.ComponentType<any>>;
  notFound?: React.ComponentType<{
    collectionName?: string;
    onNavigate?: (href: string) => void;
  }>;
  [slot: string]: unknown;
}

/**
 * Formal contract for HonoCube themes and layout templates.
 */
export interface HonoCubeTheme<TComponents = ThemeComponents> {
  /**
   * Unique identifier of the theme (e.g., "default", "twenty", "erpnext", "corporate").
   */
  name: string;

  /**
   * Optional semantic version of the theme.
   */
  version?: string;

  /**
   * Optional description of the theme's design language or target layout.
   */
  description?: string;

  /**
   * Default color appearance mode ("light" | "dark" | "system").
   */
  defaultMode?: ThemeMode;

  /**
   * Default color palette preset ("zinc", "blue", "violet", etc., or custom brand preset).
   */
  defaultPreset?: ColorPreset | string;

  /**
   * Component slots for shell, views, and fields.
   */
  components?: TComponents;
}

/**
 * Helper to define and validate a HonoCube theme with type safety.
 */
export function createTheme<TComponents = ThemeComponents>(
  theme: HonoCubeTheme<TComponents>
): HonoCubeTheme<TComponents> {
  return {
    ...theme,
    components: {
      ...(theme.components as any),
      views: {
        ...(theme.components as any)?.views,
      },
      fields: {
        ...(theme.components as any)?.fields,
      },
    } as TComponents,
  };
}

/**
 * Resolves a theme against a fallback or base theme.
 */
export function resolveTheme<TComponents = ThemeComponents>(
  customTheme?: HonoCubeTheme<TComponents>,
  baseTheme?: HonoCubeTheme<TComponents>
): HonoCubeTheme<TComponents> | undefined {
  if (!customTheme && !baseTheme) return undefined;
  if (!customTheme) return baseTheme;
  if (!baseTheme) return customTheme;
  return {
    ...baseTheme,
    ...customTheme,
    components: {
      ...(baseTheme.components as any),
      ...(customTheme.components as any),
      views: {
        ...(baseTheme.components as any)?.views,
        ...(customTheme.components as any)?.views,
      },
      fields: {
        ...(baseTheme.components as any)?.fields,
        ...(customTheme.components as any)?.fields,
      },
    } as TComponents,
  };
}

/**
 * Type guard to check if an object satisfies the HonoCubeTheme contract.
 */
export function isHonoCubeTheme(value: unknown): value is HonoCubeTheme {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof (value as any).name === "string"
  );
}
