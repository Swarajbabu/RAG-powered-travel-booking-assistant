(() => {
    const MAX_RETRIES = 2;
    const failedUrls = new Set();

    function normalizeUrlKey(url) {
        return String(url || "").split(/[?#]/, 1)[0].trim().toLowerCase();
    }

    function isMissingOrLocalUrl(url) {
        const clean = String(url || "").trim();
        if (!clean) return true;
        return clean.includes("itinerary-placeholder.svg") || clean.startsWith("/images/itinerary/");
    }

    function getQueryText(img) {
        const explicit = String(img.dataset.itineraryQuery || "").trim();
        if (explicit) return explicit;
        const alt = String(img.getAttribute("alt") || "").trim();
        return alt.replace(/^Photo\s+(?:for|of)\s+/i, "").trim();
    }

    function collectExcludedKeys(currentImg) {
        const excluded = new Set(failedUrls);
        document.querySelectorAll("img[data-itinerary-photo]").forEach((candidate) => {
            if (candidate === currentImg) return;
            const raw = candidate.currentSrc || candidate.getAttribute("src") || "";
            if (!isMissingOrLocalUrl(raw)) {
                const key = normalizeUrlKey(raw);
                if (key) excluded.add(key);
            }
        });
        return excluded;
    }

    function markCardResolved(img) {
        img.removeAttribute("hidden");
        const stopPreviewBox = img.closest(".wl-stop-preview__image");
        if (stopPreviewBox) {
            stopPreviewBox.classList.remove("wl-stop-preview__image--placeholder");
        }
        const daySummary = img.closest(".wl-day-summary");
        if (daySummary) {
            daySummary.classList.remove("is-photo-fallback");
        }
        const card = img.closest("[data-itinerary-photo-card]");
        if (card) {
            card.classList.remove("is-photo-fallback");
            const creditLink = card.querySelector("[data-itinerary-photo-credit]");
            if (creditLink && img.dataset.pendingCredit) {
                creditLink.textContent = img.dataset.pendingCredit;
                if (img.dataset.pendingCreditUrl) {
                    creditLink.setAttribute("href", img.dataset.pendingCreditUrl);
                }
            }
        }
        delete img.dataset.pendingCredit;
        delete img.dataset.pendingCreditUrl;
    }

    function markCardUnresolved(img) {
        const stopPreviewBox = img.closest(".wl-stop-preview__image");
        if (stopPreviewBox) {
            img.setAttribute("hidden", "hidden");
            stopPreviewBox.classList.add("wl-stop-preview__image--placeholder");
        }
        const daySummary = img.closest(".wl-day-summary");
        if (daySummary) {
            daySummary.classList.add("is-photo-fallback");
        }
        const card = img.closest("[data-itinerary-photo-card]");
        if (card) {
            card.classList.add("is-photo-fallback");
        }
    }

    async function resolveOnlinePhoto(img) {
        if (img.dataset.itineraryResolving === "true") return;
        const retryCount = Number(img.dataset.itineraryPhotoRetry || 0);
        if (retryCount >= MAX_RETRIES) {
            markCardUnresolved(img);
            return;
        }
        const query = getQueryText(img);
        if (!query) {
            markCardUnresolved(img);
            return;
        }

        img.dataset.itineraryResolving = "true";
        img.dataset.itineraryPhotoRetry = String(retryCount + 1);

        try {
            const params = new URLSearchParams({
                q: query,
                location: String(img.dataset.itineraryLocation || "").trim(),
                destination: String(img.dataset.itineraryDestination || "").trim(),
                kind: String(img.dataset.itineraryKind || img.dataset.itineraryPhoto || "").trim()
            });
            const excluded = Array.from(collectExcludedKeys(img)).slice(0, 60);
            if (excluded.length) {
                params.set("exclude", excluded.join(","));
            }

            const response = await fetch(`/itineraries/resolve-image?${params.toString()}`, {
                headers: { Accept: "application/json" }
            });
            if (!response.ok) {
                markCardUnresolved(img);
                return;
            }
            const data = await response.json();
            if (!data || !data.found || !data.imageUrl || isMissingOrLocalUrl(data.imageUrl)) {
                markCardUnresolved(img);
                return;
            }

            if (data.imageCredit) img.dataset.pendingCredit = data.imageCredit;
            if (data.imageCreditUrl) img.dataset.pendingCreditUrl = data.imageCreditUrl;
            img.removeAttribute("hidden");
            img.setAttribute("src", data.imageUrl);
        } catch {
            markCardUnresolved(img);
        } finally {
            delete img.dataset.itineraryResolving;
        }
    }

    function initItineraryPhotos() {
        const seenKeys = new Set();
        document.querySelectorAll("img[data-itinerary-photo]").forEach((img) => {
            img.addEventListener("load", () => {
                if (img.naturalWidth > 0) {
                    markCardResolved(img);
                }
            });

            img.addEventListener("error", () => {
                const raw = img.currentSrc || img.getAttribute("src") || "";
                const key = normalizeUrlKey(raw);
                if (key && !isMissingOrLocalUrl(raw)) {
                    failedUrls.add(key);
                }
                resolveOnlinePhoto(img);
            });

            const initialSrc = img.getAttribute("src") || "";
            if (isMissingOrLocalUrl(initialSrc)) {
                img.removeAttribute("src");
                resolveOnlinePhoto(img);
                return;
            }

            const key = normalizeUrlKey(initialSrc);
            if (key && seenKeys.has(key)) {
                img.removeAttribute("src");
                resolveOnlinePhoto(img);
                return;
            }
            if (key) {
                seenKeys.add(key);
            }

            if (img.complete) {
                if (img.naturalWidth === 0) {
                    failedUrls.add(key);
                    resolveOnlinePhoto(img);
                } else {
                    markCardResolved(img);
                }
            }
        });
    }

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initItineraryPhotos);
    } else {
        initItineraryPhotos();
    }
})();
