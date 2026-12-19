/**
 * Dialect-specific date-bucket SQL expressions for time-bucketed grouping.
 * Column references are bound by the adapter's SQL tag; the dialect is chosen
 * from the adapter, not from user input.
 *
 * Labels are IDENTICAL across dialects for the same instant:
 * year `2026`, month `2026-01`, day `2026-01-02`,
 * week `2026-W03` (ISO-8601 week-date: weeks start Monday, week 1
 * contains the year's first Thursday \u2014 PostgreSQL `IYYY-IW`, MySQL
 * `%x-%v`, SQLite computed from the week's Thursday), and hour
 * `2026-01-02 03:00`. Previously MySQL used `%Y-u%u` (calendar year +
 * Monday week, wrong ISO year at year boundaries) and SQLite
 * `%Y-W%W` (Monday weeks numbered from the first Monday), so the same
 * rows bucketed differently per dialect.
 *
 * Timezone: buckets are computed in the timezone the value is read
 * in \u2014 the session timezone for PostgreSQL `timestamptz` and MySQL
 * `timestamp`, the stored wall-clock for naive timestamp/datetime
 * columns, and the stored text for SQLite ISO strings. Honocube does
 * not convert buckets to a tenant timezone; store UTC and bucket in
 * UTC, or set the database session timezone deliberately.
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
      case "week": return sqlTag`to_char(${column}, 'IYYY-"W"IW')`;
      case "hour": return sqlTag`to_char(${column}, 'YYYY-MM-DD HH24:00')`;
    }
  } else if (dialect === "mysql") {
    switch (interval) {
      case "year": return sqlTag`DATE_FORMAT(${column}, '%Y')`;
      case "month": return sqlTag`DATE_FORMAT(${column}, '%Y-%m')`;
      case "day": return sqlTag`DATE_FORMAT(${column}, '%Y-%m-%d')`;
      // %x/%v are the ISO week-year/week (Monday start, week 1 has
      // 4+ days) \u2014 %Y/%u mixed calendar year with ISO-ish weeks.
      case "week": return sqlTag`DATE_FORMAT(${column}, '%x-W%v')`;
      case "hour": return sqlTag`DATE_FORMAT(${column}, '%Y-%m-%d %H:00')`;
    }
  } else {
    // sqlite
    switch (interval) {
      case "year": return sqlTag`strftime('%Y', ${column})`;
      case "month": return sqlTag`strftime('%Y-%m', ${column})`;
      case "day": return sqlTag`strftime('%Y-%m-%d', ${column})`;
      case "week": {
        // ISO week-date via the Thursday of the value's week: the
        // Thursday's calendar year is the ISO week-year, and the
        // week number is its ordinal week within that year.
        // `date(col, 'weekday 0', '-3 days')` lands on that Thursday
        // for every weekday (Sunday-start shift, then back 3).
        const thursday = sqlTag`date(${column}, 'weekday 0', '-3 days')`;
        return sqlTag`strftime('%Y', ${thursday}) || '-W' || printf('%02d', (cast(strftime('%j', ${thursday}) as integer) - 1) / 7 + 1)`;
      }
      case "hour": return sqlTag`strftime('%Y-%m-%d %H:00', ${column})`;
    }
  }
}
