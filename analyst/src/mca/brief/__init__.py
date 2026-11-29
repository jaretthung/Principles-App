"""Phase 2: the brief Claude writes. The model writes prose and references; code writes every number."""

from .refs import FORMATS, RefError, parse, resolve
from .render import Rendered, pack_hash, render
from .schema import DRAFT_SCHEMA, VERSION, draft_schema
from .validate import validate

__all__ = ["DRAFT_SCHEMA", "FORMATS", "VERSION", "RefError", "Rendered", "draft_schema", "pack_hash", "parse", "render", "resolve", "validate"]
