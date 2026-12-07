/** SQL helpers for full-text search strategies used by resources. */
export {
  sanitizeFts5Query,
  resolveSearchStrategy,
  buildFts5OrderExpression,
  buildFts5Subquery,
  buildTsvectorCondition,
  syncVirtualTableRecord,
} from "../../search/engine.js";
