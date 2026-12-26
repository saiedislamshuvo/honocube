import type React from "react";
import type { AppInstance } from "../config/app-types.js";
import type { Collection, InferRecord } from "../config/collection-types.js";
import type { HonoCubeTheme } from "../theme/theme-contract.js";

export type WorkspaceRouteType =
  | "home"
  | "list"
  | "create"
  | "detail"
  | "singleton"
  | "not-found";

export interface WorkspaceResolvedRoute {
  type: WorkspaceRouteType;
  collectionName?: string;
  collection?: Collection<any>;
  recordId?: string | number;
  slug: string[];
}

export interface WorkspacePageProps {
  app: AppInstance;
  params?:
    | {
        slug?: string[] | string;
        [key: string]: any;
      }
    | Promise<{ slug?: string[] | string; [key: string]: any }>;
  searchParams?:
    | Record<string, string | string[] | undefined>
    | Promise<Record<string, string | string[] | undefined>>;
  dashboard?: React.ReactNode;
  notFoundSlot?: React.ReactNode;
  theme?: HonoCubeTheme;
  onNavigate?: (href: string) => void;
  className?: string;
}

export interface WorkspaceDashboardProps {
  app: AppInstance;
  onNavigate?: (href: string) => void;
  className?: string;
}

export interface CollectionDetailPageProps<TCollection extends Collection<any>> {
  collection: TCollection;
  recordId: string | number;
  onNavigate?: (href: string) => void;
  onRecordSaved?: (record: InferRecord<TCollection>) => void;
  className?: string;
}
