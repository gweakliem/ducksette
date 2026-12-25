"""Build the frozen DuckLake catalog pointing at the prepared Parquet at a public base URL."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import duckdb

from .layout import TableLayout, quote_ident, quote_str


@dataclass
class CatalogResult:
    path: Path
    tables: list[tuple[str, int, int]]  # (table, files, rows)
    size_bytes: int


def build_catalog(
    con: duckdb.DuckDBPyConnection,
    dataset: str,
    out_root: Path,
    base_url: str,
    layouts: list[TableLayout],
) -> CatalogResult:
    base_url = base_url.rstrip("/")
    if not base_url:
        raise ValueError("base_url is required to build the catalog (--base-url or spec base_url)")

    catalog = out_root / "lake" / f"{dataset}.ducklake"
    catalog.parent.mkdir(parents=True, exist_ok=True)
    catalog.unlink(missing_ok=True)
    data_path = out_root / "lake" / "_unused"
    data_path.mkdir(parents=True, exist_ok=True)

    con.execute("INSTALL ducklake")
    con.execute("LOAD ducklake")
    con.execute(
        f"ATTACH 'ducklake:{catalog}' AS lake (DATA_PATH {quote_str(str(data_path) + '/')})"
    )
    summary: list[tuple[str, int, int]] = []
    try:
        for layout in layouts:
            t = layout.spec
            schema = ", ".join(f"{quote_ident(n)} {ty}" for n, ty in layout.columns)
            con.execute(f"CREATE TABLE lake.{quote_ident(t.name)} ({schema})")
            hive = "true" if t.partitions else "false"
            for rel in layout.files:
                url = f"{base_url}/{rel}"
                con.execute(
                    f"CALL ducklake_add_data_files('lake', {quote_str(t.name)}, "
                    f"{quote_str(url)}, hive_partitioning := {hive})"
                )
            count = con.execute(f"SELECT count(*) FROM lake.{quote_ident(t.name)}").fetchone()[0]
            if count != layout.rows:
                raise RuntimeError(
                    f"table {t.name!r}: catalog reads {count} rows but {layout.rows} were prepared"
                )
            summary.append((t.name, len(layout.files), count))
    finally:
        con.execute("DETACH lake")

    return CatalogResult(path=catalog, tables=summary, size_bytes=catalog.stat().st_size)
