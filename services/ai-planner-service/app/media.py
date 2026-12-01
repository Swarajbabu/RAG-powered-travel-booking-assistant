import asyncio
import re
from html import unescape
from urllib.parse import quote, urlencode

import httpx


PLACEHOLDER_IMAGE_URL = "/images/itinerary-placeholder.svg"
MEDIA_TIMEOUT_SECONDS = 3.0
WIKIMEDIA_USER_AGENT = (
    "WanderlustPlanner/1.0 "
    "(https://github.com/Swarajbabu/Wanderlust-Travel-Stay-Booking-Application) python-httpx"
)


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


async def find_wikimedia_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
) -> dict[str, str] | None:
    query = " ".join(part for part in (name, destination) if part)
    async with semaphore:
        try:
            response = await client.get(
                "https://commons.wikimedia.org/w/api.php",
                params={
                    "action": "query",
                    "generator": "search",
                    "gsrsearch": f"{query} filetype:bitmap",
                    "gsrnamespace": 6,
                    "gsrlimit": 1,
                    "prop": "imageinfo",
                    "iiprop": "url|extmetadata",
                    "iiurlwidth": 500,
                    "format": "json",
                },
                headers={"User-Agent": WIKIMEDIA_USER_AGENT},
                timeout=MEDIA_TIMEOUT_SECONDS,
            )
            response.raise_for_status()
            payload = response.json()
        except (httpx.HTTPError, ValueError):
            return None

    if not isinstance(payload, dict):
        return None
    query_payload = payload.get("query", {})
    pages = query_payload.get("pages", {}) if isinstance(query_payload, dict) else {}
    if not isinstance(pages, dict):
        return None
    for page in pages.values():
        if not isinstance(page, dict):
            continue
        image_info = page.get("imageinfo")
        if not isinstance(image_info, list) or not image_info:
            continue
        metadata = image_info[0]
        if not isinstance(metadata, dict):
            continue
        image_url = metadata.get("thumburl") or metadata.get("url")
        if not isinstance(image_url, str) or not image_url.startswith("https://"):
            continue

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
    return None


async def resolve_image(
    client: httpx.AsyncClient,
    name: str,
    destination: str,
    semaphore: asyncio.Semaphore,
) -> tuple[dict[str, str], bool]:
    image = await find_wikimedia_image(client, name, destination, semaphore)
    if image:
        return image, False
    return placeholder_image(), True
