"""#product tags in a weekly-log entry's text, resolved against the products the user defined.

A product belongs to one stream (`planner_products.block`). A `#slug` token in the text of an entry made or edited from the weekly
log (`in_log`) becomes a product only when it names a product the entry may carry:

- the entry has a stream: only that stream's products count;
- the entry has no stream and the slug belongs to exactly one live (not archived) stream: that stream is set too (convenience);
- the slug belongs to several live streams: ambiguous, the entry stays as it is and the token stays in the text;
- anything else (unknown slug, another stream's product, a month name): the token stays literal text.

A resolved token leaves the text (the product is a chip beside it, the words are not lost); a text that would be left empty keeps its
tokens. Same match as the rest of the app: `rules.tag_slug(tag) == product.slug`, so `#DNS` and `#dns` are one product."""
import re

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.planner import QuarterStream
from app.services import planner_products
from app.services.rules import HASHTAG, MAX_ITEM_TAGS, MAX_TEXT_CHARS, tag_slug


async def live_streams(db: AsyncSession, user_id: int) -> set[str]:
    """Stream slugs whose latest quarter row is not archived (the rule `_known_stream` applies)."""
    rows = (await db.execute(select(QuarterStream.slug, QuarterStream.status).where(QuarterStream.user_id == user_id)
                             .order_by(QuarterStream.quarter))).all()
    return {slug for slug, status in dict(rows).items() if status != "archived"}


async def product_map(db: AsyncSession, user_id: int) -> dict[str, set[str]]:
    """{product slug: the streams that have a product of that slug}."""
    out: dict[str, set[str]] = {}
    for p in await planner_products.rows_of(db, user_id):
        out.setdefault(p.slug, set()).add(p.block)
    return out


def _clean(text: str) -> str:
    return " ".join(text.split())


async def resolve(db: AsyncSession, user_id: int, text: str, stream: str | None) -> tuple[str, str | None, list[str]]:
    """(text without the resolved tokens, stream to use, product slugs found in the text). `stream` is already checked as known."""
    given = stream
    tokens = [(m, tag_slug(m.group(1))) for m in HASHTAG.finditer(text)]
    if not tokens:
        return _clean(text), stream, []
    owners = await product_map(db, user_id)
    if stream is None:
        live = await live_streams(db, user_id)
        for _, slug in tokens:
            homes = owners.get(slug, set()) & live
            if len(homes) == 1:
                stream = next(iter(homes))
                break
    if stream is None:
        return _clean(text), None, []
    found: list[str] = []
    spans: list[tuple[int, int]] = []
    for m, slug in tokens:
        if stream in owners.get(slug, set()):
            if slug not in found:
                found.append(slug)
            spans.append(m.span())
    rest = text
    for start, end in reversed(spans):
        rest = rest[:start] + rest[end:]
    rest = _clean(rest)
    if not rest or len(rest) > MAX_TEXT_CHARS:  # a text of only tags keeps them; never an empty entry
        return _clean(text), given, []
    return rest, stream, found


async def explicit(db: AsyncSession, user_id: int, stream: str | None, products: list[str], existing: list[str] | None = None) -> list[str]:
    """The products a client picked by hand: products of `stream`, or a tag the item already carries (older free-form tags are kept
    while the stream is unchanged). ValueError (422) for any other."""
    if not products:
        return []
    if stream is None:
        raise ValueError("products need a stream")
    mine = {p.slug for p in await planner_products.rows_of(db, user_id, stream)} | {tag_slug(t) for t in existing or []}
    out: list[str] = []
    for tag in products:
        slug = tag_slug(tag)
        if slug not in mine:
            raise ValueError(f"unknown product '{tag}' for this stream")
        if slug not in out:
            out.append(slug)
    return out


async def keep_for(db: AsyncSession, user_id: int, stream: str | None, products: list[str]) -> list[str]:
    """`products` that the stream has (the menu-bar app's pickStream rule); none under no stream."""
    if stream is None:
        return []
    mine = {p.slug for p in await planner_products.rows_of(db, user_id, stream)}
    return [t for t in products if tag_slug(t) in mine]


def merge(*lists: list[str]) -> list[str]:
    out: list[str] = []
    for tags in lists:
        for tag in tags:
            if tag_slug(tag) not in {tag_slug(x) for x in out}:
                out.append(tag)
    if len(out) > MAX_ITEM_TAGS:
        raise ValueError(f"at most {MAX_ITEM_TAGS} tags")
    return out
