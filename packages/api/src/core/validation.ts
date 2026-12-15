import { StandardSchemaV1 } from "../types.js";
import { ValidationError } from "../utils/errors.js";

/**
 * A validator that follows the Standard Schema protocol.
 *
 * Zod 3.25+, Zod 4, Valibot and ArkType all produce schemas of this shape.
 */
export type Validator = StandardSchemaV1<any, any>;

/**
 * Checks whether a value implements the Standard Schema protocol.
 *
 * The check is on the protocol and not on the constructor: `instanceof`
 * compares constructor identity, so a schema built by a *second copy* of the
 * same library would not be recognised — and the framework would then skip
 * validation altogether.
 */
export function isStandardSchema(value: unknown): value is Validator {
  return (
    typeof value === "object" &&
    value !== null &&
    "~standard" in value &&
    typeof (value as any)["~standard"]?.validate === "function"
  );
}

/**
 * Runs a validator and returns the validated value.
 *
 * A rejected input is reported as a `ValidationError` carrying the issues of
 * the schema, which the framework turns into the `VALIDATION_ERROR`
 * response.
 */
export async function validateWith<T = any>(schema: Validator, input: unknown): Promise<T> {
  const result = await schema["~standard"].validate(input);
  if (result.issues) {
    throw new ValidationError(result.issues);
  }
  return result.value as T;
}

/**
 * The update path validates a partial payload.
 *
 * A Zod schema can produce a partial of itself. A schema from another
 * library cannot, so it is used as it is and the resource is expected to
 * declare a separate update schema.
 */
export function partialValidator(schema: Validator): Validator {
  if (typeof (schema as any).partial === "function") {
    return (schema as any).partial();
  }
  return schema;
}

/**
 * Resolves the create and the update validator of a resource.
 *
 * A resource may declare a single schema, a `[create, update]` pair, or an
 * object with a `create` and an `update` schema.
 */
export function resolveValidators(validator: any): { create: Validator; update: Validator } {
  if (Array.isArray(validator)) {
    return {
      create: validator[0],
      update: validator[1] ?? partialValidator(validator[0]),
    };
  }

  if (isStandardSchema(validator)) {
    return { create: validator, update: partialValidator(validator) };
  }

  const create = validator.create;
  const update = validator.update ?? partialValidator(create);
  return { create, update };
}

/**
 * Reads the `ids` of a batch body.
 *
 * The framework validates the shape of a batch body itself, so it does not
 * need a validation library to do it.
 */
function parseIds(body: unknown): (string | number)[] {
  const issues: StandardSchemaV1.Issue[] = [];

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ValidationError([{ message: "Expected an object with an 'ids' array" }]);
  }

  const ids = (body as { ids?: unknown }).ids;

  if (!Array.isArray(ids) || ids.length === 0) {
    issues.push({ message: "Expected a non-empty array of ids", path: ["ids"] });
  } else {
    ids.forEach((id, index) => {
      if (typeof id !== "string" && typeof id !== "number") {
        issues.push({ message: "Expected a string or a number", path: ["ids", index] });
      }
    });
  }

  if (issues.length > 0) {
    throw new ValidationError(issues);
  }

  return ids as (string | number)[];
}

/**
 * The body of a batch update: the rows to change and the data to apply.
 * The data itself is validated by the update validator of the resource.
 */
export function parseBatchUpdateBody(body: unknown): { ids: (string | number)[]; data: any } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ValidationError([{ message: "Expected an object with 'ids' and 'data'" }]);
  }
  return { ids: parseIds(body), data: (body as { data?: unknown }).data };
}

/**
 * The body of a batch delete: the rows to delete.
 */
export function parseBatchDeleteBody(body: unknown): { ids: (string | number)[] } {
  return { ids: parseIds(body) };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Batch create body: `{ items: [...] }`, each item a create payload. */
export function parseBatchCreateBody(body: unknown): { items: any[] } {
  if (!isPlainObject(body) || !Array.isArray(body.items) || body.items.length === 0) {
    throw new ValidationError([{ message: "Expected an object with a non-empty 'items' array", path: ["items"] }]);
  }
  body.items.forEach((item: unknown, index: number) => {
    if (!isPlainObject(item)) {
      throw new ValidationError([{ message: "Expected an object", path: ["items", index] }]);
    }
  });
  return { items: body.items };
}

/**
 * Batch update body, two modes:
 * - shared patch: `{ ids: [...], data: {...} }`
 * - per-row patches: `{ items: [{ id, data }, ...] }`
 */
export function parseBatchUpdateItemsBody(
  body: unknown
): { mode: "shared"; ids: (string | number)[]; data: any } | { mode: "per-row"; items: Array<{ id: string | number; data: any }> } {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ message: "Expected an object with 'ids'/'data' or 'items'" }]);
  }
  if (Array.isArray(body.items)) {
    if (body.items.length === 0) {
      throw new ValidationError([{ message: "Expected a non-empty 'items' array", path: ["items"] }]);
    }
    const items = body.items.map((item: unknown, index: number) => {
      if (!isPlainObject(item) || (typeof item.id !== "string" && typeof item.id !== "number")) {
        throw new ValidationError([{ message: "Expected { id, data }", path: ["items", index] }]);
      }
      if (!isPlainObject(item.data)) {
        throw new ValidationError([{ message: "Expected an object 'data'", path: ["items", index, "data"] }]);
      }
      return { id: item.id as string | number, data: item.data };
    });
    return { mode: "per-row", items };
  }
  const parsed = parseBatchUpdateBody(body);
  if (!isPlainObject(parsed.data)) {
    throw new ValidationError([{ message: "Expected an object 'data'", path: ["data"] }]);
  }
  return { mode: "shared", ...parsed };
}

/** Batch transition body: `{ ids: [...], action, reason? }`. */
export function parseBatchTransitionBody(body: unknown): { ids: (string | number)[]; action: string; reason?: string } {
  const { ids } = parseBatchDeleteBody(body);
  const action = (body as any).action;
  if (typeof action !== "string" || !action.trim()) {
    throw new ValidationError([{ message: "Expected a non-empty string 'action'", path: ["action"] }]);
  }
  const reason = (body as any).reason;
  if (reason !== undefined && typeof reason !== "string") {
    throw new ValidationError([{ message: "Expected a string 'reason'", path: ["reason"] }]);
  }
  return { ids, action, reason };
}

/** Single transition body: `{ action, reason?, expectedState?, expectedVersion? }` — no field edits. */
export function parseTransitionBody(body: unknown): {
  action: string; reason?: string; expectedState?: string; expectedVersion?: string | number;
} {
  if (!isPlainObject(body)) {
    throw new ValidationError([{ message: "Expected an object with an 'action'" }]);
  }
  const allowed = new Set(["action", "reason", "expectedState", "expectedVersion"]);
  const extra = Object.keys(body).filter((k) => !allowed.has(k));
  if (extra.length > 0) {
    throw new ValidationError([{
      message: `Transition accepts only action/reason/expectedState/expectedVersion; field edits belong to PATCH. Unexpected: ${extra.join(", ")}`,
      path: extra,
    }]);
  }
  if (typeof body.action !== "string" || !body.action.trim()) {
    throw new ValidationError([{ message: "Expected a non-empty string 'action'", path: ["action"] }]);
  }
  for (const key of ["reason", "expectedState"] as const) {
    if (body[key] !== undefined && typeof body[key] !== "string") {
      throw new ValidationError([{ message: `Expected a string '${key}'`, path: [key] }]);
    }
  }
  if (body.expectedVersion !== undefined && typeof body.expectedVersion !== "string" && typeof body.expectedVersion !== "number") {
    throw new ValidationError([{ message: "Expected a string or number 'expectedVersion'", path: ["expectedVersion"] }]);
  }
  return body as any;
}
