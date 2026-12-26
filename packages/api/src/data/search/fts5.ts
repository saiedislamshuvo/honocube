/** SQL helpers for full-text search strategies used by resources. */
export {
  sanitizeFts5Query,
  resolveSearchStrategy,
  buildFts5OrderExpression,
  buildFts5Subquery,
  buildFts5MatchQuery,
  buildFts5RankedIdQuery,
  buildSearchSubqueries,
  buildTsvectorCondition,
  escapeLikePattern,
  buildLikeCondition,
  indexableSearchFields,
  syncVirtualTableRecord,
} from "../../data/search/engine.js";
