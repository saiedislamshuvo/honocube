import type { Collection, PermissionPresentation } from "./collection-types.js";
import type { HonoCubeTheme } from "../theme/theme-contract.js";

export type AuthType = "bearer" | "cookie" | "custom";

export interface AuthConfig {
  type: AuthType;
  getToken?: () => string | null | Promise<string | null>;
  loginUrl?: string;
  logoutUrl?: string;
  headerName?: string;
  tokenPrefix?: string;
}

export interface TenantConfig {
  header?: string;
  getTenantId?: () => string | null | Promise<string | null>;
}

export interface IdempotencyConfig {
  enabled?: boolean;
  header?: string;
  generateKey?: () => string;
}

export interface CustomNavigationLink {
  label: string;
  href: string;
  icon?: string;
  badge?: string | number;
}

export type NavigationItem = Collection<any> | CustomNavigationLink;

export interface NavigationGroup {
  group: string;
  icon?: string;
  items: NavigationItem[];
}

export type ShellElementPosition = "sidebar" | "header" | "none";

export type ThemeMode = "light" | "dark" | "system";
export type ColorPreset =
  | "zinc"
  | "slate"
  | "blue"
  | "emerald"
  | "violet"
  | "rose"
  | "orange";

export interface ThemeConfig {
  defaultTheme?: ThemeMode;
  defaultPreset?: ColorPreset | string;
  enablePresets?: boolean;
  theme?: HonoCubeTheme;
}

export interface AppLayoutConfig {
  tenantSwitcher?: ShellElementPosition;
  userProfile?: ShellElementPosition;
  sidebarCollapseMode?: "icon" | "offcanvas";
  themeToggle?: boolean;
  themePresets?: boolean;
}

export interface AppConfig {
  title: string;
  apiBaseUrl: string;
  auth?: AuthConfig;
  tenant?: TenantConfig;
  theme?: ThemeConfig | HonoCubeTheme;
  idempotency?: IdempotencyConfig;
  /**
   * App-wide permission presentation default for denied methods.
   * `hide` unless set; a collection's own `permissionPresentation`
   * wins over this.
   */
  permissions?: { presentation?: PermissionPresentation };
  navigation?: NavigationGroup[];
  collections?: Collection<any>[];
  extraCollections?: Collection<any>[];
  layout?: AppLayoutConfig;
  components?: {
    fields?: Record<string, any>;
    views?: Record<string, any>;
  };
}

export interface AppInstance extends AppConfig {
  readonly _isApp: true;
  getCollection: (name: string) => Collection<any> | undefined;
  getCollections: () => Collection<any>[];
  getNavigation: () => NavigationGroup[];
  getTheme?: () => HonoCubeTheme | undefined;
}
