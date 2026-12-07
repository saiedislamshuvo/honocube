/**
 * Dialect-specific date-bucket SQL expressions for time-bucketed grouping.
 * Column references are bound by the adapter's SQL tag; the dialect is chosen
 * from the adapter, not from user input.
 */
export function buildDateBucketSql(
  dialect: "postgresql" | "mysql" | "sqlite",
  sqlTag: any,
  column: any,
  interval: "year" | "month" | "day" | "week" | "hour"
) {
  if (dialect === "postgresql") {
    switch (interval) {
      case "year": return sqlTag`to_char(${column}, 'YYYY')`;
      case "month": return sqlTag`to_char(${column}, 'YYYY-MM')`;
      case "day": return sqlTag`to_char(${column}, 'YYYY-MM-DD')`;
      case "week": return sqlTag`to_char(${column}, 'IYYY-IW')`;
      case "hour": return sqlTag`to_char(${column}, 'YYYY-MM-DD HH24:00')`;
    }
  } else if (dialect === "mysql") {
    switch (interval) {
      case "year": return sqlTag`DATE_FORMAT(${column}, '%Y')`;
      case "month": return sqlTag`DATE_FORMAT(${column}, '%Y-%m')`;
      case "day": return sqlTag`DATE_FORMAT(${column}, '%Y-%m-%d')`;
      case "week": return sqlTag`DATE_FORMAT(${column}, '%Y-u%u')`;
      case "hour": return sqlTag`DATE_FORMAT(${column}, '%Y-%m-%d %H:00')`;
    }
  } else {
    // sqlite
    switch (interval) {
      case "year": return sqlTag`strftime('%Y', ${column})`;
      case "month": return sqlTag`strftime('%Y-%m', ${column})`;
      case "day": return sqlTag`strftime('%Y-%m-%d', ${column})`;
      case "week": return sqlTag`strftime('%Y-W%W', ${column})`;
      case "hour": return sqlTag`strftime('%Y-%m-%d %H:00', ${column})`;
    }
  }
}
