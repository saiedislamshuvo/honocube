import type { AppConfig, AppInstance } from "../config/app-types.js";
import { ApiClientError } from "./errors.js";

export interface PaginationParams {
  page?: number;
  limit?: number;
  cursor?: string;
  after?: string;
  before?: string;
}

export interface QueryParams extends PaginationParams, Record<string, unknown> {
  sort?: string;
  order?: "asc" | "desc";
  search?: string;
  q?: string;
  filters?: Record<string, unknown>;
}

export interface PaginationMeta {
  total?: number;
  page?: number;
  limit?: number;
  totalPages?: number;
  hasNext?: boolean;
  hasPrevious?: boolean;
  hasPrev?: boolean;
  nextCursor?: string;
  prevCursor?: string;
  [key: string]: unknown;
}

export interface ApiResponse<T = unknown> {
  success: boolean;
  data: T;
  /**
   * List meta is flat on the wire (`meta.total`, `meta.page`,
   * `meta.nextCursor`, …); `meta.pagination` is accepted as a legacy
   * nesting. Read it through `paginationMetaOf`, never by guessing.
   */
  meta?: PaginationMeta & {
    pagination?: PaginationMeta;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** Normalizes list pagination meta from either wire shape. */
export function paginationMetaOf(
  response: ApiResponse<unknown> | undefined | null
): PaginationMeta {
  const meta = response?.meta;
  if (!meta) return {};
  const { pagination, ...flat } = meta;
  return { ...flat, ...(pagination ?? {}) };
}

export interface ApiClientOptions {
  apiBaseUrl: string;
  auth?: AppConfig["auth"];
  tenant?: AppConfig["tenant"];
  idempotency?: AppConfig["idempotency"];
  fetch?: typeof fetch;
}

export interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: unknown;
  params?: QueryParams;
}

export interface ApiClient {
  readonly apiBaseUrl: string;
  readonly auth?: AppConfig["auth"];
  readonly tenant?: AppConfig["tenant"];
  readonly idempotency?: AppConfig["idempotency"];
  buildUrl: (path: string, params?: QueryParams) => string;
  request: <T = unknown>(path: string, options?: RequestOptions) => Promise<ApiResponse<T>>;
  get: <T = unknown>(path: string, params?: QueryParams, init?: Omit<RequestOptions, "params" | "method">) => Promise<ApiResponse<T>>;
  post: <T = unknown>(path: string, body?: unknown, init?: Omit<RequestOptions, "body" | "method">) => Promise<ApiResponse<T>>;
  patch: <T = unknown>(path: string, body?: unknown, init?: Omit<RequestOptions, "body" | "method">) => Promise<ApiResponse<T>>;
  put: <T = unknown>(path: string, body?: unknown, init?: Omit<RequestOptions, "body" | "method">) => Promise<ApiResponse<T>>;
  delete: <T = unknown>(path: string, init?: Omit<RequestOptions, "method">) => Promise<ApiResponse<T>>;
}

export function createApiClient(options: ApiClientOptions | AppInstance | AppConfig): ApiClient {
  const apiBaseUrl = options.apiBaseUrl.replace(/\/+$/, "");
  const auth = options.auth;
  const tenant = options.tenant;
  const idempotency = options.idempotency;
  const customFetch = "fetch" in options && options.fetch ? options.fetch : globalThis.fetch.bind(globalThis);

  const buildHeaders = async (method: string, customHeaders?: HeadersInit): Promise<Headers> => {
    const headers = new Headers(customHeaders);

    // 1. Bearer Token Auth
    if (auth?.type === "bearer" && typeof auth.getToken === "function") {
      const token = await auth.getToken();
      if (token) {
        const headerName = auth.headerName || "Authorization";
        const prefix = auth.tokenPrefix ?? "Bearer ";
        headers.set(headerName, `${prefix}${token}`);
      }
    }

    // 2. Multi-Tenancy / Workspace Isolation
    if (typeof tenant?.getTenantId === "function") {
      const tenantId = await tenant.getTenantId();
      if (tenantId) {
        const headerName = tenant.header || "X-Tenant-Id";
        headers.set(headerName, tenantId);
      }
    }

    // 3. Mutation Idempotency
    const isMutation = ["POST", "PATCH", "DELETE", "PUT"].includes(method.toUpperCase());
    if (isMutation && idempotency?.enabled !== false) {
      const headerName = idempotency?.header || "Idempotency-Key";
      if (!headers.has(headerName)) {
        const key = idempotency?.generateKey
          ? idempotency.generateKey()
          : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : Math.random().toString(36).substring(2) + Date.now().toString(36);
        headers.set(headerName, key);
      }
    }

    return headers;
  };

  const buildUrl = (path: string, params?: QueryParams): string => {
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    const normalizedPath =
      apiBaseUrl.replace(/\/+$/, "").endsWith("/api") && cleanPath.startsWith("/api/")
        ? cleanPath.slice(4)
        : cleanPath;
    const isAbsolute = apiBaseUrl.startsWith("http://") || apiBaseUrl.startsWith("https://");
    const base = isAbsolute
      ? apiBaseUrl.replace(/\/+$/, "")
      : typeof window !== "undefined" && window.location?.origin
      ? String(window.location.origin) + (apiBaseUrl ? "/" + apiBaseUrl.replace(/^\/+|\/+$/g, "") : "")
      : "http://localhost" + (apiBaseUrl ? "/" + apiBaseUrl.replace(/^\/+|\/+$/g, "") : "");
    const url = new URL(base + normalizedPath);

    if (params) {
      // The backend list contract is `sort=<field>&order=asc|desc`.
      // Frontend sort strings ("-field", "field:desc") are translated
      // here, once, so no caller can send a sort the server misreads
      // as a column name. An explicit `order` wins over the string.
      const entries = Object.entries(params);
      const explicitOrder = params.order;
      for (const [key, value] of entries) {
        if (value === undefined || value === null) continue;

        if (key === "filters" && typeof value === "object" && !Array.isArray(value)) {
          for (const [fKey, fVal] of Object.entries(value as Record<string, unknown>)) {
            if (fVal !== undefined && fVal !== null && fVal !== "") {
              url.searchParams.set(fKey, String(fVal));
            }
          }
        } else if (key === "search" || key === "q") {
          if (String(value) !== "") url.searchParams.set("q", String(value));
        } else if (key === "sort") {
          const raw = String(value);
          let field = raw;
          let order: string | undefined;
          if (raw.startsWith("-")) {
            field = raw.slice(1);
            order = "desc";
          } else if (raw.includes(":")) {
            const [f, o] = raw.split(":");
            field = f ?? raw;
            order = o?.toLowerCase() === "desc" ? "desc" : "asc";
          }
          if (field) url.searchParams.set("sort", field);
          const resolvedOrder = explicitOrder ?? order;
          if (resolvedOrder) url.searchParams.set("order", String(resolvedOrder));
        } else if (key === "order") {
          if (!params.sort) url.searchParams.set("order", String(value));
        } else if (Array.isArray(value)) {
          url.searchParams.set(key, value.join(","));
        } else {
          url.searchParams.set(key, String(value));
        }
      }
    }

    return isAbsolute ? url.toString() : `${url.pathname}${url.search}`;
  };

  const request = async <T = unknown>(
    path: string,
    requestOptions: RequestOptions = {}
  ): Promise<ApiResponse<T>> => {
    const { params, headers: customHeaders, body, method = "GET", ...rest } = requestOptions;
    const url = buildUrl(path, params);
    const headers = await buildHeaders(method, customHeaders);

    let finalBody: BodyInit | undefined = undefined;
    if (body !== undefined && body !== null) {
      if (typeof body === "string" || body instanceof FormData || body instanceof Blob) {
        finalBody = body;
      } else {
        if (!headers.has("Content-Type")) {
          headers.set("Content-Type", "application/json");
        }
        finalBody = JSON.stringify(body);
      }
    }

    const response = await customFetch(url, {
      ...rest,
      method,
      headers,
      body: finalBody,
    });

    const isJson = response.headers.get("content-type")?.includes("application/json");
    let responseData: any = null;

    if (isJson) {
      try {
        responseData = await response.json();
      } catch {
        responseData = null;
      }
    } else {
      responseData = await response.text();
    }

    if (!response.ok) {
      throw ApiClientError.fromResponse(response.status, responseData, response.headers);
    }

    if (responseData && typeof responseData === "object" && "success" in responseData) {
      return responseData as ApiResponse<T>;
    }

    // Plugin routes (metadata, audit) answer `{ data, total }`
    // without the kernel `success` flag; that is still an envelope,
    // not a payload to wrap again.
    if (
      responseData &&
      typeof responseData === "object" &&
      !Array.isArray(responseData) &&
      "data" in responseData
    ) {
      return { success: true, ...responseData } as ApiResponse<T>;
    }

    return {
      success: true,
      data: responseData as T,
    };
  };

  const get = <T = unknown>(path: string, params?: QueryParams, init?: Omit<RequestOptions, "params" | "method">): Promise<ApiResponse<T>> => {
    return request<T>(path, { ...init, method: "GET", params });
  };

  const post = <T = unknown>(path: string, body?: unknown, init?: Omit<RequestOptions, "body" | "method">): Promise<ApiResponse<T>> => {
    return request<T>(path, { ...init, method: "POST", body });
  };

  const patch = <T = unknown>(path: string, body?: unknown, init?: Omit<RequestOptions, "body" | "method">): Promise<ApiResponse<T>> => {
    return request<T>(path, { ...init, method: "PATCH", body });
  };

  const put = <T = unknown>(path: string, body?: unknown, init?: Omit<RequestOptions, "body" | "method">): Promise<ApiResponse<T>> => {
    return request<T>(path, { ...init, method: "PUT", body });
  };

  const deleteFn = <T = unknown>(path: string, init?: Omit<RequestOptions, "method">): Promise<ApiResponse<T>> => {
    return request<T>(path, { ...init, method: "DELETE" });
  };

  return {
    apiBaseUrl,
    auth,
    tenant,
    idempotency,
    buildUrl,
    request,
    get,
    post,
    patch,
    put,
    delete: deleteFn,
  };
}
