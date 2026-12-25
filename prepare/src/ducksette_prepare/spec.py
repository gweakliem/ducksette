"""Load and validate a prepare spec (JSON)."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

IDENT_FIRST = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_")
IDENT = IDENT_FIRST | set("0123456789-")
COMPRESSIONS = {"uncompressed", "snappy", "gzip", "zstd", "lz4", "brotli"}
FORMATS = {"parquet", "csv", "json"}
DEFAULT_ROW_GROUP_SIZE = 122_880


class SpecError(ValueError):
    pass


@dataclass
class TableSpec:
    name: str
    input: str | list[str]
    format: str
    sort_by: list[str] = field(default_factory=list)
    partitions: list[str] = field(default_factory=list)
    row_group_size: int = DEFAULT_ROW_GROUP_SIZE
    compression: str = "zstd"


@dataclass
class PrepareSpec:
    dataset: str
    base_url: str
    out: Path
    tables: list[TableSpec]


def _ident(value: Any, what: str) -> str:
    if not isinstance(value, str) or not value or not set(value) <= IDENT or value[0] not in IDENT_FIRST:
        raise SpecError(f"{what} must be a plain identifier, got {value!r}")
    return value


def _infer_format(paths: list[str]) -> str:
    first = paths[0].lower()
    if first.endswith(".csv") or first.endswith(".csv.gz"):
        return "csv"
    if first.endswith(".json") or first.endswith(".ndjson") or first.endswith(".jsonl"):
        return "json"
    return "parquet"


def load_spec(path: Path) -> PrepareSpec:
    try:
        raw = json.loads(path.read_text())
    except FileNotFoundError:
        raise SpecError(f"spec file not found: {path}") from None
    except json.JSONDecodeError as e:
        raise SpecError(f"{path}: invalid JSON: {e}") from None
    if not isinstance(raw, dict):
        raise SpecError(f"{path}: spec must be a JSON object")

    dataset = _ident(raw.get("dataset"), "dataset")
    out_raw = raw.get("out")
    if not isinstance(out_raw, str) or not out_raw:
        raise SpecError("out is required (directory for prepared parquet/ and lake/)")
    base_url = raw.get("base_url", "")
    if base_url and not isinstance(base_url, str):
        raise SpecError("base_url must be a string")
    if base_url:
        base_url = base_url.rstrip("/")

    tables_raw = raw.get("tables")
    if not isinstance(tables_raw, list) or not tables_raw:
        raise SpecError("tables must be a non-empty list")

    tables: list[TableSpec] = []
    names: set[str] = set()
    for i, t in enumerate(tables_raw):
        where = f"tables[{i}]"
        if not isinstance(t, dict):
            raise SpecError(f"{where} must be an object")
        name = _ident(t.get("name"), f"{where}.name")
        if name in names:
            raise SpecError(f"duplicate table name {name!r}")
        names.add(name)
        inp = t.get("input")
        if isinstance(inp, str):
            inputs = [inp]
        elif isinstance(inp, list) and inp and all(isinstance(x, str) and x for x in inp):
            inputs = list(inp)
        else:
            raise SpecError(f"{where}.input must be a path/glob string or a non-empty list of paths")
        fmt = t.get("format") or _infer_format(inputs)
        if fmt not in FORMATS:
            raise SpecError(f"{where}.format must be one of {sorted(FORMATS)}, got {fmt!r}")
        sort_by = t.get("sort_by") or []
        if not isinstance(sort_by, list):
            raise SpecError(f"{where}.sort_by must be a list of column names")
        sort_by = [_ident(c, f"{where}.sort_by") for c in sort_by]
        partitions = t.get("partitions") or []
        if not isinstance(partitions, list):
            raise SpecError(f"{where}.partitions must be a list of column names")
        partitions = [_ident(c, f"{where}.partitions") for c in partitions]
        if len(set(partitions)) != len(partitions):
            raise SpecError(f"{where}.partitions contains duplicates")
        rgs = t.get("row_group_size", DEFAULT_ROW_GROUP_SIZE)
        if not isinstance(rgs, int) or isinstance(rgs, bool) or rgs <= 0:
            raise SpecError(f"{where}.row_group_size must be a positive integer")
        comp = t.get("compression", "zstd")
        if comp not in COMPRESSIONS:
            raise SpecError(f"{where}.compression must be one of {sorted(COMPRESSIONS)}, got {comp!r}")
        tables.append(
            TableSpec(
                name=name,
                input=inp,
                format=fmt,
                sort_by=sort_by,
                partitions=partitions,
                row_group_size=rgs,
                compression=comp,
            )
        )

    return PrepareSpec(dataset=dataset, base_url=base_url, out=Path(out_raw), tables=tables)
