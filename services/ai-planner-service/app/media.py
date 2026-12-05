import asyncio
import re
import time
from html import unescape
from urllib.parse import quote, urlencode, urlparse

import httpx

from .state import ImageRegistryEntry, normalize_image_key


PLACEHOLDER_IMAGE_URL = "/images/itinerary-placeholder.svg"
MEDIA_TIMEOUT_SECONDS = 4.0
_OPENVERSE_COOLDOWN_UNTIL = 0.0

WIKIMEDIA_USER_AGENT = (
    "WanderlustPlanner/1.0 "
    "(https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application) python-httpx"
)
IMAGE_SEARCH_SUFFIXES = (
    "night market",
    "heritage walk",
    "nature walk",
    "forest walk",
    "adventure park",
    "theme park",
    "viewpoint",
    "view point",
    "trek",
    "trail",
    "walk",
    "tour",
    "experience",
    "park",
    "market",
)
IMAGE_SEARCH_STOP_WORDS = {
    "the", "of", "at", "in", "on", "and", "near", "to", "with", "for", "a", "an"
}
ITEM_KIND_HINTS = {
    "food": "dish cuisine street food restaurant",
    "meal": "dish meal cuisine restaurant",
    "photo_spot": "scenic landmark photography view",
    "shopping": "market craft souvenir shop",
    "activity": "travel experience cultural outdoor activity",
    "attraction": "landmark travel architecture",
    "place": "landmark travel architecture",
}


def build_directions_url(
    name: str,
    destination: str,
    travel_mode: str,
    coordinates: list[float] | tuple[float, float] | None = None,
    location_name: str | None = None,
) -> str:
    if coordinates and len(coordinates) == 2:
        # Mapbox coordinates use [longitude, latitude]; Google Maps expects latitude first.
        directions_destination = f"{coordinates[1]},{coordinates[0]}"
    else:
        search_text = ", ".join(
            part for part in (location_name, name, destination) if part
        )
        directions_destination = search_text

    query = urlencode({
        "api": "1",
        "destination": directions_destination,
        "travelmode": travel_mode,
    })
    return f"https://www.google.com/maps/dir/?{query}"


def _plain_text(value: object) -> str:
    if not isinstance(value, str):
        return ""
    return unescape(re.sub(r"<[^>]*>", "", value)).strip()


def placeholder_image() -> dict[str, str]:
    return {
        "imageUrl": PLACEHOLDER_IMAGE_URL,
        "imageCredit": "Wanderlust placeholder",
        "imageCreditUrl": "",
    }


def _image_search_names(name: str) -> list[str]:
    """Return a specific place name plus a less restrictive search variant."""
    normalized = re.sub(r"\s+", " ", _plain_text(name)).strip(" ,")
    place_name = normalized
    lowered = place_name.casefold()
    changed = True
    while changed:
        changed = False
        for suffix in IMAGE_SEARCH_SUFFIXES:
            ending = f" {suffix}"
            if lowered.endswith(ending):
                place_name = place_name[: -len(ending)].strip(" ,")
                lowered = place_name.casefold()
                changed = True
                break

    variants = [place_name, normalized]
    result = []
    for variant in variants:
        if variant and variant.casefold() not in {item.casefold() for item in result}:
            result.append(variant)
    return result


def _merge_search_terms(*values: str) -> str:
    terms = []
    seen = set()
    for value in values:
        for term in re.findall(r"[\w]+", _plain_text(value), flags=re.UNICODE):
            key = term.casefold()
            if key not in seen:
                seen.add(key)
                terms.append(term)
    return " ".join(terms)


def _normalized_image_key(image_url: str) -> str:
    return normalize_image_key(image_url)


def _candidate_score(title: object, place_name: str, destination: str) -> int:
    title_terms = {
        term.casefold()
        for term in re.findall(r"[\w]+", str(title), flags=re.UNICODE)
    }
    destination_terms = {
        term.casefold()
        for term in re.findall(r"[\w]+", _plain_text(destination), flags=re.UNICODE)
    }
    place_terms = {
        term.casefold()
        for term in re.findall(r"[\w]+", place_name, flags=re.UNICODE)
        if term.casefold() not in IMAGE_SEARCH_STOP_WORDS
        and term.casefold() not in destination_terms
    }
    # Don't use a destination-only result as a photo for a named stop.
    if place_terms and not (place_terms & title_terms):
        return 0
    return len(place_terms & title_terms)


def _relevance_score(text: str, *reference_values: str) -> int:
    text_terms = {
        term.casefold()
        for term in re.findall(r"[\w]+", _plain_text(text), flags=re.UNICODE)
    }
    ref_terms = set()
    for val in reference_values:
        for term in re.findall(r"[\w]+", _plain_text(val), flags=re.UNICODE):
            lowered = term.casefold()
            if lowered not in IMAGE_SEARCH_STOP_WORDS and len(lowered) >= 2:
                ref_terms.add(lowered)
    return len(text_terms & ref_terms)


async def _reserve_candidate(
    candidate: dict[str, str],
    reserved_image_urls: set[str] | None,
    reservation_lock: asyncio.Lock | None,
    image_registry: dict[str, ImageRegistryEntry] | None = None,
    provider: str = "",
    task_id: str = "",
    item_name: str = "",
) -> bool:
    image_key = _normalized_image_key(candidate["imageUrl"])
    if not image_key:
        return False
    if reserved_image_urls is None:
        if image_registry is not None:
            image_registry[image_key] = ImageRegistryEntry(
                image_id=image_key,
                image_url=candidate["imageUrl"],
                source_url=candidate.get("imageCreditUrl", ""),
                provider=provider,
                verified_accessible=True,
                assigned_task_id=task_id,
                assigned_item_name=item_name,
            )
        return True
    if reservation_lock is None:
        reservation_lock = _get_default_reservation_lock()
    async with reservation_lock:
        if image_key in reserved_image_urls:
            return False
        reserved_image_urls.add(image_key)
        if image_registry is not None:
            image_registry[image_key] = ImageRegistryEntry(
                image_id=image_key,
                image_url=candidate["imageUrl"],
                source_url=candidate.get("imageCreditUrl", ""),
                provider=provider,
                verified_accessible=True,
                assigned_task_id=task_id,
                assigned_item_name=item_name,
            )
        return True


def _safe_http_url(url: str, fallback: str = "") -> str:
    candidate = str(url or "").strip()
    if not candidate:
        return fallback
    parsed = urlparse(candidate)
    if parsed.scheme.lower() in {"http", "https"} and parsed.netloc:
        return candidate
    return fallback


_DEFAULT_RESERVATION_LOCK: asyncio.Lock | None = None


def _get_default_reservation_lock() -> asyncio.Lock:
    global _DEFAULT_RESERVATION_LOCK
    if _DEFAULT_RESERVATION_LOCK is None:
        _DEFAULT_RESERVATION_LOCK = asyncio.Lock()
    return _DEFAULT_RESERVATION_LOCK


def _image_from_page(page: dict) -> dict[str, str] | None:
    image_info = page.get("imageinfo")
    if not isinstance(image_info, list) or not image_info:
        return None
    metadata = image_info[0]
    if not isinstance(metadata, dict):
        return None
    mime_type = metadata.get("mime")
    if isinstance(mime_type, str) and (
        not mime_type.startswith("image/") or mime_type == "image/svg+xml"
    ):
        return None
    image_url = metadata.get("thumburl") or metadata.get("url")
    if not isinstance(image_url, str) or not image_url.startswith("https://"):
        return None
    if image_url.lower().endswith(".svg") or "placeholder" in image_url.lower():
        return None

    extmetadata = metadata.get("extmetadata", {})
    if not isinstance(extmetadata, dict):
        extmetadata = {}
    artist_metadata = extmetadata.get("Artist", {})
    license_metadata = extmetadata.get("LicenseShortName", {})
    artist = _plain_text(
        artist_metadata.get("value") if isinstance(artist_metadata, dict) else ""
    )
    license_name = _plain_text(
        license_metadata.get("value")
        if isinstance(license_metadata, dict)
        else ""
    )
    credit_parts = ["Wikimedia Commons"]
    if artist:
        credit_parts.append(artist)
    if license_name:
        credit_parts.append(license_name)
    title = page.get("title", "")
    credit_url = (
        "https://commons.wikimedia.org/wiki/"
        + quote(str(title).replace(" ", "_"), safe="():")
    )
    return {
        "imageUrl": image_url,
        "imageCredit": " · ".join(credit_parts),
        "imageCreditUrl": credit_url,
    }


async def verify_image_accessible(
    client: httpx.AsyncClient,
    image_url: str,
    timeout: float = 2.5,
) -> bool:
    """Verify that an external HTTPS image URL responds cleanly with an image content-type."""
    if not isinstance(image_url, str) or not image_url.startswith("https://"):
        return False
    lowered = image_url.lower()
    if lowered.endswith(".svg") or "placeholder" in lowered or "/images/itinerary/" in lowered:
        return False
    try:
        response = await client.head(
            image_url,
            headers={"User-Agent": WIKIMEDIA_USER_AGENT},
            follow_redirects=True,
            timeout=timeout,
        )
        if response.status_code == 405:
            response = await client.get(
                image_url,
                headers={"User-Agent": WIKIMEDIA_USER_AGENT, "Range": "bytes=0-1024"},
                follow_redirects=True,
                timeout=timeout,
            )
        if response.status_code >= 400:
            return False
        ctype = (response.headers.get("content-type") or "").lower()
        return not ctype or ctype.startswith("image/") or "octet-stream" in ctype
    except httpx.HTTPError:
        return False


async def find_wikimedia_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
    reserved_image_urls: set[str] | None = None,
    reservation_lock: asyncio.Lock | None = None,
    image_registry: dict[str, ImageRegistryEntry] | None = None,
    task_id: str = "",
) -> dict[str, str] | None:
    place_names = _image_search_names(name)
    destination_text = re.sub(r"\s+", " ", _plain_text(destination)).strip(" ,")
    queries = []
    for place_name in place_names:
        for query in (_merge_search_terms(place_name, destination_text), place_name):
            if query and query.casefold() not in {item.casefold() for item in queries}:
                queries.append(query)

    for query in queries[:3]:
        try:
            async with semaphore:
                response = await client.get(
                    "https://commons.wikimedia.org/w/api.php",
                    params={
                        "action": "query",
                        "generator": "search",
                        "gsrsearch": query,
                        "gsrnamespace": 6,
                        "gsrlimit": 8,
                        "prop": "imageinfo",
                        "iiprop": "url|extmetadata|mime",
                        "iiurlwidth": 500,
                        "format": "json",
                    },
                    headers={"User-Agent": WIKIMEDIA_USER_AGENT},
                    timeout=MEDIA_TIMEOUT_SECONDS,
                )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            continue

        if not isinstance(payload, dict):
            continue
        query_payload = payload.get("query", {})
        pages = query_payload.get("pages", {}) if isinstance(query_payload, dict) else {}
        if not isinstance(pages, dict):
            continue

        scored_pages = []
        for page in pages.values():
            if not isinstance(page, dict):
                continue
            imageinfo = page.get("imageinfo")
            extmetadata = (
                imageinfo[0].get("extmetadata", {})
                if isinstance(imageinfo, list) and imageinfo and isinstance(imageinfo[0], dict)
                else {}
            )
            desc = _plain_text(
                (extmetadata.get("ImageDescription") or {}).get("value", "")
                if isinstance(extmetadata, dict)
                else ""
            )
            cats = _plain_text(
                (extmetadata.get("Categories") or {}).get("value", "")
                if isinstance(extmetadata, dict)
                else ""
            )
            score = _candidate_score(
                f"{page.get('title', '')} {desc} {cats}",
                place_names[0],
                destination,
            )
            if score:
                scored_pages.append((score, page))
        scored_pages.sort(key=lambda item: item[0], reverse=True)

        candidates = [
            image
            for _, page in scored_pages
            if (image := _image_from_page(page)) is not None
        ]
        for candidate in candidates:
            if await _reserve_candidate(
                candidate,
                reserved_image_urls,
                reservation_lock,
                image_registry=image_registry,
                provider="wikimedia_commons",
                task_id=task_id,
                item_name=name,
            ):
                return candidate
    return None


async def find_wikipedia_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
    location_name: str = "",
    reserved_image_urls: set[str] | None = None,
    reservation_lock: asyncio.Lock | None = None,
    item_kind: str = "",
    image_registry: dict[str, ImageRegistryEntry] | None = None,
    task_id: str = "",
) -> dict[str, str] | None:
    place_names = _image_search_names(name)
    kind_hint = ITEM_KIND_HINTS.get(item_kind, "").split(" ")[0]
    queries = []
    for base in place_names:
        for extra in (location_name, destination, ""):
            q = _merge_search_terms(base, extra)
            if q and q.casefold() not in {x.casefold() for x in queries}:
                queries.append(q)
    for broad in (
        _merge_search_terms(place_names[0], kind_hint),
        _merge_search_terms(location_name, kind_hint),
    ):
        if broad and broad.casefold() not in {x.casefold() for x in queries}:
            queries.append(broad)

    for query in queries[:2]:
        try:
            async with semaphore:
                response = await client.get(
                    "https://en.wikipedia.org/w/api.php",
                    params={
                        "action": "query",
                        "generator": "search",
                        "gsrsearch": query,
                        "gsrlimit": 6,
                        "prop": "pageimages|info|extracts",
                        "piprop": "thumbnail",
                        "pithumbsize": 640,
                        "inprop": "url",
                        "exintro": "1",
                        "explaintext": "1",
                        "exchars": "240",
                        "format": "json",
                    },
                    headers={"User-Agent": WIKIMEDIA_USER_AGENT},
                    timeout=MEDIA_TIMEOUT_SECONDS,
                )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            continue

        pages = payload.get("query", {}).get("pages", {}) if isinstance(payload, dict) else {}
        if not isinstance(pages, dict):
            continue

        scored = []
        for page in pages.values():
            if not isinstance(page, dict):
                continue
            thumb = page.get("thumbnail", {})
            src = thumb.get("source") if isinstance(thumb, dict) else None
            if (
                not isinstance(src, str)
                or not src.startswith("https://")
                or src.lower().endswith(".svg")
                or "placeholder" in src.lower()
            ):
                continue
            title = str(page.get("title", ""))
            extract = _plain_text(page.get("extract") or "")
            combined_text = f"{title} {extract}".strip()
            item_score = _relevance_score(combined_text, place_names[0], location_name)
            if item_score == 0:
                continue
            score = item_score + _relevance_score(combined_text, destination)
            scored.append((score, page, src, title))
        scored.sort(key=lambda item: item[0], reverse=True)

        for _, page, src, title in scored:
            candidate = {
                "imageUrl": src,
                "imageCredit": f"Wikipedia · {title}",
                "imageCreditUrl": _safe_http_url(
                    page.get("fullurl"),
                    f"https://en.wikipedia.org/wiki/{quote(title.replace(' ', '_'))}",
                ),
            }
            if await _reserve_candidate(
                candidate,
                reserved_image_urls,
                reservation_lock,
                image_registry=image_registry,
                provider="wikipedia",
                task_id=task_id,
                item_name=name,
            ):
                return candidate
    return None


async def find_openverse_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
    location_name: str = "",
    item_kind: str = "",
    reserved_image_urls: set[str] | None = None,
    reservation_lock: asyncio.Lock | None = None,
    image_registry: dict[str, ImageRegistryEntry] | None = None,
    task_id: str = "",
) -> dict[str, str] | None:
    global _OPENVERSE_COOLDOWN_UNTIL
    if time.monotonic() < _OPENVERSE_COOLDOWN_UNTIL:
        return None

    clean_name = _image_search_names(name)[0] if _image_search_names(name) else _plain_text(name)
    kind_hint = ITEM_KIND_HINTS.get(item_kind, "")
    queries = []
    for candidate_q in (
        _merge_search_terms(clean_name, location_name, destination),
        _merge_search_terms(clean_name, destination),
        _merge_search_terms(clean_name, kind_hint.split(" ")[0] if kind_hint else ""),
        clean_name,
    ):
        if candidate_q and candidate_q.casefold() not in {q.casefold() for q in queries}:
            queries.append(candidate_q)

    for idx, query in enumerate(queries[:2]):
        if time.monotonic() < _OPENVERSE_COOLDOWN_UNTIL:
            return None
        try:
            async with semaphore:
                response = await client.get(
                    "https://api.openverse.org/v1/images/",
                    params={
                        "q": query,
                        "page_size": 10,
                        "mature": "false",
                    },
                    headers={"User-Agent": WIKIMEDIA_USER_AGENT},
                    timeout=MEDIA_TIMEOUT_SECONDS,
                )
            if response.status_code in (429, 503):
                _OPENVERSE_COOLDOWN_UNTIL = time.monotonic() + 45.0
                return None
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            continue

        results = payload.get("results") if isinstance(payload, dict) else None
        if not isinstance(results, list) or not results:
            continue

        scored_results = []
        for item in results:
            if not isinstance(item, dict):
                continue
            img_url = item.get("thumbnail") or item.get("url")
            if not isinstance(img_url, str) or not img_url.startswith("https://"):
                continue
            lowered_url = img_url.lower()
            if lowered_url.endswith(".svg") or "placeholder" in lowered_url:
                continue
            title = _plain_text(item.get("title") or "")
            tags_text = " ".join(
                str(tag.get("name", ""))
                for tag in (item.get("tags") or [])
                if isinstance(tag, dict)
            )
            score = _relevance_score(
                f"{title} {tags_text}",
                clean_name,
                location_name,
                destination,
            )
            if idx == 0 and score == 0:
                continue
            scored_results.append((score, item, img_url))

        scored_results.sort(key=lambda entry: entry[0], reverse=True)
        for _, item, img_url in scored_results:
            creator = _plain_text(item.get("creator") or "")
            license_name = str(item.get("license") or "").upper()
            credit_parts = ["Openverse"]
            if creator:
                credit_parts.append(creator)
            if license_name:
                credit_parts.append(
                    f"CC {license_name}" if not license_name.startswith("CC") else license_name
                )
            candidate = {
                "imageUrl": img_url,
                "imageCredit": " · ".join(credit_parts),
                "imageCreditUrl": _safe_http_url(
                    item.get("foreign_landing_url") or item.get("detail_url"),
                    img_url,
                ),
            }
            if await _reserve_candidate(
                candidate,
                reserved_image_urls,
                reservation_lock,
                image_registry=image_registry,
                provider="openverse",
                task_id=task_id,
                item_name=name,
            ):
                return candidate
    return None


async def resolve_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
    reserved_image_urls: set[str] | None = None,
    reservation_lock: asyncio.Lock | None = None,
    location_name: str = "",
    item_kind: str = "",
    image_registry: dict[str, ImageRegistryEntry] | None = None,
    task_id: str = "",
) -> tuple[dict[str, str], bool]:
    # Food, shopping, photo spots, and activities try visual Openverse + Wikipedia first; landmarks try Wikimedia Commons first.
    if item_kind in {"food", "meal", "shopping", "photo_spot", "activity"}:
        providers = (
            lambda: find_openverse_image(
                client, name, destination, semaphore, location_name, item_kind,
                reserved_image_urls, reservation_lock, image_registry=image_registry, task_id=task_id,
            ),
            lambda: find_wikipedia_image(
                client, name, destination, semaphore, location_name,
                reserved_image_urls, reservation_lock, item_kind=item_kind,
                image_registry=image_registry, task_id=task_id,
            ),
            lambda: find_wikimedia_image(
                client, name, destination, semaphore, reserved_image_urls,
                reservation_lock, image_registry=image_registry, task_id=task_id,
            ),
        )
    else:
        providers = (
            lambda: find_wikimedia_image(
                client, name, destination, semaphore, reserved_image_urls,
                reservation_lock, image_registry=image_registry, task_id=task_id,
            ),
            lambda: find_wikipedia_image(
                client, name, destination, semaphore, location_name,
                reserved_image_urls, reservation_lock, item_kind=item_kind,
                image_registry=image_registry, task_id=task_id,
            ),
            lambda: find_openverse_image(
                client, name, destination, semaphore, location_name, item_kind,
                reserved_image_urls, reservation_lock, image_registry=image_registry, task_id=task_id,
            ),
        )

    for attempt_provider in providers:
        image = await attempt_provider()
        if image:
            return image, False

    return placeholder_image(), True
