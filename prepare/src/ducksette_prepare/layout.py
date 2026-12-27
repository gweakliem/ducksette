"""Write a table as well-laid-out Parquet (sorted, optional Hive partitions, row-group size)."""

from __future__ import annotations

import glob
import shutil
from dataclasses import dataclass
from pathlib import Path

import duckdb

from .spec import TableSpec


def quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def quote_str(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


@dataclass
class TableLayout:
    spec: TableSpec
    columns: list[tuple[str, str]]  # (name, DuckDB type), including partition columns
    files: list[str]  # paths relative to the out directory
    rows: int
    row_groups: int
    size_bytes: int


def _inputs(table: TableSpec) -> list[str]:
    return [table.input] if isinstance(table.input, str) else list(table.input)


def source_sql(table: TableSpec) -> str:
    inputs = _inputs(table)
    fn = {"parquet": "read_parquet", "csv": "read_csv_auto", "json": "read_json_auto"}[table.format]
    if len(inputs) == 1:
        arg = quote_str(inputs[0])
    else:
        arg = "[" + ", ".join(quote_str(i) for i in inputs) + "]"
    return f"{fn}({arg})"


def _check_inputs(table: TableSpec) -> None:
    for pattern in _inputs(table):
        if not glob.glob(pattern):
            raise FileNotFoundError(f"table {table.name!r}: input matches no files: {pattern}")


def describe_input(con: duckdb.DuckDBPyConnection, table: TableSpec) -> list[tuple[str, str]]:
    _check_inputs(table)
    rows = con.execute(f"DESCRIBE SELECT * FROM {source_sql(table)}").fetchall()
    columns = [(r[0], r[1]) for r in rows]
    names = {c for c, _ in columns}
    for col in [*table.sort_by, *table.partitions]:
        if col not in names:
            raise ValueError(
                f"table {table.name!r}: column {col!r} not in input ({', '.join(c for c, _ in columns)})"
            )
    return columns


def scan_table(
    con: duckdb.DuckDBPyConnection,
    table: TableSpec,
    out_root: Path,
    columns: list[tuple[str, str]] | None = None,
) -> TableLayout:
    """Inspect Parquet already written under out_root/parquet/<name>."""
    if columns is None:
        columns = describe_input(con, table)
    directory = out_root / "parquet" / table.name
    files = sorted(str(p.relative_to(out_root)) for p in directory.rglob("*.parquet"))
    if not files:
        raise FileNotFoundError(f"table {table.name!r}: no Parquet files under {directory} (run build first)")
    rows = row_groups = size_bytes = 0
    for rel in files:
        path = out_root / rel
        size_bytes += path.stat().st_size
        r, g = con.execute(
            f"SELECT num_rows, num_row_groups FROM parquet_file_metadata({quote_str(str(path))})"
        ).fetchone()
        rows += r
        row_groups += g
    return TableLayout(
        spec=table,
        columns=columns,
        files=files,
        rows=rows,
        row_groups=row_groups,
        size_bytes=size_bytes,
    )


def write_table(con: duckdb.DuckDBPyConnection, table: TableSpec, out_root: Path) -> TableLayout:
    columns = describe_input(con, table)
    target = out_root / "parquet" / table.name
    if target.is_dir():
        shutil.rmtree(target)
    elif target.exists():
        target.unlink()
    target.parent.mkdir(parents=True, exist_ok=True)

    select = f"SELECT * FROM {source_sql(table)}"
    if table.sort_by:
        select += " ORDER BY " + ", ".join(quote_ident(c) for c in table.sort_by)
    options = ["FORMAT PARQUET"]
    if table.partitions:
        options.append("PARTITION_BY (" + ", ".join(quote_ident(c) for c in table.partitions) + ")")
    options += [
        f"ROW_GROUP_SIZE {table.row_group_size}",
        f"COMPRESSION {table.compression}",
    ]
    if table.partitions:
        copy_target = target
        options.append("FILENAME_PATTERN 'part_{i}'")
    else:
        # Without PARTITION_BY, DuckDB's COPY TO treats the target as a file, not
        # a directory (even with FILENAME_PATTERN). Point it at a fixed file name
        # so unpartitioned tables still live under parquet/<table>/ and scan_table finds them.
        target.mkdir(parents=True, exist_ok=True)
        copy_target = target / "part_0.parquet"
    # Single-threaded COPY so ORDER BY produces globally sorted row groups (good min/max stats).
    con.execute("SET threads=1")
    try:
        con.execute(f"COPY ({select}) TO {quote_str(str(copy_target))} ({', '.join(options)})")
    finally:
        con.execute("RESET threads")

    layout = scan_table(con, table, out_root, columns)
    expected = con.execute(f"SELECT count(*) FROM {source_sql(table)}").fetchone()[0]
    if layout.rows != expected:
        raise RuntimeError(
            f"table {table.name!r}: wrote {layout.rows} rows but input has {expected}"
        )
    return layout
