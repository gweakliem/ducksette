"""Build a small summary DuckDB file for instant landing pages.

The summary is a plain DuckDB database (`<out>/summary/<dataset>.duckdb`) with:

- `tables(table_name, row_count, column_count, sample_rows)` — one row per table
- `column_stats(...)` — the same columns `SUMMARIZE` returns, per table/column
- `facets(table_name, column_name, value, n, rank, truncated)` — top facet counts
  for low-cardinality columns (unfiltered)
- `sample_<table>` — the first N rows ordered by the table's first column (with
  an internal `__summary_order` column), which is what the table view's default
  landing page shows

DuckDB-Wasm attaches it read-only under the `summary` alias and falls back to
live queries when it is absent.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import duckdb

from .layout import TableLayout, quote_ident, quote_str

DEFAULT_FACET_MAX_DISTINCT = 500
DEFAULT_FACET_LIMIT = 50
DEFAULT_SAMPLE_ROWS = 100


@dataclass
class SummaryTableResult:
    table: str
    rows: int
    facet_columns: int
    sample_rows: int


@dataclass
class SummaryResult:
    path: Path
    tables: list[SummaryTableResult]
    size_bytes: int


def _parquet_source(out_root: Path, layout: TableLayout) -> str:
    paths = [quote_str(str(out_root / rel)) for rel in layout.files]
    return f"read_parquet([{', '.join(paths)}])"


def build_summary(
    dataset: str,
    out_root: Path,
    layouts: list[TableLayout],
    facet_max_distinct: int = DEFAULT_FACET_MAX_DISTINCT,
    facet_limit: int = DEFAULT_FACET_LIMIT,
    sample_rows: int = DEFAULT_SAMPLE_ROWS,
) -> SummaryResult:
    path = out_root / "summary" / f"{dataset}.duckdb"
    path.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("", ".wal"):
        Path(f"{path}{suffix}").unlink(missing_ok=True)

    con = duckdb.connect(str(path))
    results: list[SummaryTableResult] = []
    try:
        con.execute(
            "CREATE TABLE tables ("
            "table_name VARCHAR, row_count BIGINT, column_count INTEGER, sample_rows INTEGER)"
        )
        con.execute(
            "CREATE TABLE column_stats ("
            "table_name VARCHAR, ordinal_position INTEGER, column_name VARCHAR, column_type VARCHAR, "
            "min VARCHAR, max VARCHAR, approx_unique BIGINT, avg VARCHAR, std VARCHAR, "
            "q25 VARCHAR, q50 VARCHAR, q75 VARCHAR, count BIGINT, null_percentage DOUBLE)"
        )
        con.execute(
            "CREATE TABLE facets ("
            "table_name VARCHAR, column_name VARCHAR, value VARCHAR, n BIGINT, "
            "rank INTEGER, truncated BOOLEAN)"
        )

        for layout in layouts:
            name = layout.spec.name
            source = _parquet_source(out_root, layout)

            stats = con.execute(f"SUMMARIZE SELECT * FROM {source}").fetchall()
            for ordinal, row in enumerate(stats, start=1):
                (column_name, column_type, vmin, vmax, approx_unique, avg, std,
                 q25, q50, q75, count, null_percentage) = row
                con.execute(
                    "INSERT INTO column_stats VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [name, ordinal, column_name, column_type, vmin, vmax, approx_unique,
                     avg, std, q25, q50, q75, count,
                     None if null_percentage is None else float(null_percentage)],
                )

            facet_columns = 0
            for row in stats:
                column_name, column_type, approx_unique = row[0], row[1], row[4]
                if approx_unique is None or approx_unique <= 0 or approx_unique > facet_max_distinct:
                    continue
                ident = quote_ident(column_name)
                values = con.execute(
                    f"SELECT CAST(v AS VARCHAR) AS value, n FROM ("
                    f"  SELECT {ident} AS v, count(*) AS n FROM {source} "
                    f"  WHERE {ident} IS NOT NULL GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT {facet_limit + 1}"
                    f")"
                ).fetchall()
                truncated = len(values) > facet_limit
                values = values[:facet_limit]
                for rank, (value, n) in enumerate(values):
                    con.execute(
                        "INSERT INTO facets VALUES (?, ?, ?, ?, ?, ?)",
                        [name, column_name, value, n, rank, truncated],
                    )
                facet_columns += 1

            first_column = quote_ident(layout.columns[0][0])
            sample_table = quote_ident(f"sample_{name}")
            con.execute(
                f"CREATE TABLE {sample_table} AS "
                f"SELECT row_number() OVER (ORDER BY {first_column} ASC NULLS LAST) AS __summary_order, * "
                f"FROM {source} ORDER BY __summary_order LIMIT {sample_rows}"
            )
            n_sample = con.execute(f"SELECT count(*) FROM {sample_table}").fetchone()[0]
            con.execute(
                "INSERT INTO tables VALUES (?, ?, ?, ?)",
                [name, layout.rows, len(layout.columns), n_sample],
            )
            results.append(
                SummaryTableResult(
                    table=name,
                    rows=layout.rows,
                    facet_columns=facet_columns,
                    sample_rows=n_sample,
                )
            )
    finally:
        con.close()

    return SummaryResult(path=path, tables=results, size_bytes=path.stat().st_size)
