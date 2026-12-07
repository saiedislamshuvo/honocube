/** Canonical data-layer port. Adapter abstraction: base types for selection,
 * insert, update, delete, count, transactions, batch and dialect helpers.
 */
export type {
  DatabaseAdapter,
  DatabaseOperators,
  DatabaseStrategy,
  FindFirstOptions,
  FindManyOptions,
} from "../adapters/base.js";
