"""ducksette-prepare CLI.

  ducksette-prepare build   <spec.json> [--out DIR] [--base-url URL] [--no-catalog] [--no-summary]
  ducksette-prepare catalog <spec.json> [--out DIR] [--base-url URL]
  ducksette-prepare summary <spec.json> [--out DIR]
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import duckdb

from . import __version__
from .catalog import build_catalog
from .layout import TableLayout, scan_table, write_table
from .spec import PrepareSpec, SpecError, load_spec
from .summary import SummaryResult, build_summary


def _human(n: int) -> str:
    size = float(n)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.1f} {unit}" if unit != "B" else f"{int(size)} B"
        size /= 1024
    return f"{n} B"


def _print_layout(layout: TableLayout) -> None:
    t = layout.spec
    parts = f", partitions: {', '.join(t.partitions)}" if t.partitions else ""
    sort = f", sorted by {', '.join(t.sort_by)}" if t.sort_by else ""
    print(
        f"    {len(layout.files)} file(s), {layout.rows:,} rows, {_human(layout.size_bytes)}, "
        f"{layout.row_groups} row group(s){parts}{sort}"
    )


def _print_summary(result: SummaryResult) -> None:
    print(f"  summary: {result.path} ({_human(result.size_bytes)})")
    for t in result.tables:
        print(
            f"    {t.table}: {t.rows:,} rows, {t.facet_columns} facet column(s), "
            f"{t.sample_rows} sample row(s)"
        )


def _resolve(spec: PrepareSpec, args: argparse.Namespace) -> tuple[Path, str]:
    out = Path(args.out) if args.out else spec.out
    base_url = (args.base_url if args.base_url is not None else spec.base_url).rstrip("/")
    return out, base_url


def cmd_build(args: argparse.Namespace) -> int:
    spec = load_spec(Path(args.spec))
    out, base_url = _resolve(spec, args)
    if not args.no_catalog and not base_url:
        raise SpecError("base_url is required to build the catalog (set it in the spec or pass --base-url)")

    print(f"Preparing dataset {spec.dataset} -> {out}" + (f" (base {base_url})" if base_url else ""))
    con = duckdb.connect()
    layouts = []
    try:
        for table in spec.tables:
            print(f"  {table.name}: {table.format} from {table.input}")
            layout = write_table(con, table, out)
            _print_layout(layout)
            layouts.append(layout)
        if args.no_summary:
            print("  summary: skipped (--no-summary)")
        else:
            _print_summary(build_summary(spec.dataset, out, layouts))
        if args.no_catalog:
            print("  catalog: skipped (--no-catalog)")
        else:
            result = build_catalog(con, spec.dataset, out, base_url, layouts)
            print(f"  catalog: {result.path} ({_human(result.size_bytes)})")
            for name, files, rows in result.tables:
                print(f"    {name}: {files} file(s), {rows:,} rows verified")
    finally:
        con.close()

    if not args.no_catalog:
        print(
            "Next: publish the prepared tree so the catalog URLs resolve "
            f"({base_url}/parquet/... and {base_url}/lake/{spec.dataset}.ducklake)."
        )
    return 0


def cmd_catalog(args: argparse.Namespace) -> int:
    spec = load_spec(Path(args.spec))
    out, base_url = _resolve(spec, args)
    if not base_url:
        raise SpecError("base_url is required (set it in the spec or pass --base-url)")

    print(f"Building catalog for {spec.dataset} from {out} (base {base_url})")
    con = duckdb.connect()
    try:
        layouts = []
        for table in spec.tables:
            layout = scan_table(con, table, out)
            print(f"  {table.name}: {len(layout.files)} file(s) on disk")
            layouts.append(layout)
        result = build_catalog(con, spec.dataset, out, base_url, layouts)
        print(f"  catalog: {result.path} ({_human(result.size_bytes)})")
        for name, files, rows in result.tables:
            print(f"    {name}: {files} file(s), {rows:,} rows verified")
    finally:
        con.close()
    return 0


def cmd_summary(args: argparse.Namespace) -> int:
    spec = load_spec(Path(args.spec))
    out, _ = _resolve(spec, args)
    print(f"Building summary for {spec.dataset} from {out}")
    con = duckdb.connect()
    try:
        layouts = []
        for table in spec.tables:
            layout = scan_table(con, table, out)
            print(f"  {table.name}: {len(layout.files)} file(s) on disk")
            layouts.append(layout)
    finally:
        con.close()
    _print_summary(build_summary(spec.dataset, out, layouts))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="ducksette-prepare",
        description="Prepare raw data as sorted/partitioned Parquet and a frozen DuckLake catalog.",
    )
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    for name, func, help_text in (
        ("build", cmd_build, "write Parquet, the summary artifact and the frozen DuckLake catalog"),
        ("catalog", cmd_catalog, "rebuild only the catalog from Parquet already written"),
        ("summary", cmd_summary, "rebuild only the summary artifact from Parquet already written"),
    ):
        p = sub.add_parser(name, help=help_text)
        p.add_argument("spec", help="path to the prepare spec (JSON)")
        p.add_argument("--out", help="output directory (overrides spec out)")
        p.add_argument("--base-url", help="public URL of the output directory (overrides spec base_url)")
        if name == "build":
            p.add_argument("--no-catalog", action="store_true", help="skip the catalog")
            p.add_argument("--no-summary", action="store_true", help="skip the summary artifact")
        p.set_defaults(func=func)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except (SpecError, FileNotFoundError, ValueError, RuntimeError, duckdb.Error) as e:
        print(f"error: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
