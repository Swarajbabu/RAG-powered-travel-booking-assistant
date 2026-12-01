import asyncio
import re
from html import unescape
from urllib.parse import quote, urlencode, urlsplit, urlunsplit

import httpx


PLACEHOLDER_IMAGE_URL = "/images/itinerary-placeholder.svg"
MEDIA_TIMEOUT_SECONDS = 3.0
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
IMAGE_SEARCH_STOP_WORDS = {"the", "of", "at", "in", "on", "and", "near", "to"}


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
    parsed = urlsplit(image_url)
    return urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))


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


async def find_wikimedia_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
    reserved_image_urls: set[str] | None = None,
    reservation_lock: asyncio.Lock | None = None,
) -> dict[str, str] | None:
    place_names = _image_search_names(name)
    destination_text = re.sub(r"\s+", " ", _plain_text(destination)).strip(" ,")
    queries = []
    for place_name in place_names:
        for query in (_merge_search_terms(place_name, destination_text), place_name):
            if query and query.casefold() not in {item.casefold() for item in queries}:
                queries.append(query)

    async with semaphore:
        for query in queries:
            try:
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
                score = _candidate_score(page.get("title", ""), place_names[0], destination)
                if score:
                    scored_pages.append((score, page))
            scored_pages.sort(key=lambda item: item[0], reverse=True)

            candidates = [
                image
                for _, page in scored_pages
                if (image := _image_from_page(page)) is not None
            ]
            for candidate in candidates:
                if reserved_image_urls is None:
                    return candidate
                image_key = _normalized_image_key(candidate["imageUrl"])
                if reservation_lock is None:
                    reservation_lock = asyncio.Lock()
                async with reservation_lock:
                    if image_key in reserved_image_urls:
                        continue
                    reserved_image_urls.add(image_key)
                    return candidate
    return None


async def resolve_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
    reserved_image_urls: set[str] | None = None,
    reservation_lock: asyncio.Lock | None = None,
) -> tuple[dict[str, str], bool]:
    image = await find_wikimedia_image(
        client,
        name,
        destination,
        semaphore,
        reserved_image_urls,
        reservation_lock,
    )
    if image:
        return image, False
    return placeholder_image(), True
