(() => {
    let fallbackPhotos;

    async function replaceBrokenPhoto(image) {
        if (!image.matches("img[data-itinerary-photo]")) return;
        const kind = image.dataset.itineraryPhoto;
        delete image.dataset.itineraryPhoto;
        const card = image.closest("[data-itinerary-photo-card]");

        if (kind === "scenery" && card?.classList.contains("wl-stop-preview__image")) {
            card.classList.add("wl-stop-preview__image--placeholder");
            image.remove();
            return;
        }

        try {
            fallbackPhotos ??= fetch("/images/itinerary/fallbacks.json").then((response) => response.json());
            const { imageUrl, imageCredit, imageCreditUrl } = (await fallbackPhotos)[kind];
            let credit = card?.querySelector("[data-itinerary-photo-credit]");
            if (!credit) {
                credit = document.createElement("a");
                credit.className = "small text-muted d-block";
                image.after(credit);
            }
            credit.href = imageCreditUrl;
            credit.textContent = imageCredit;
            credit.target = "_blank";
            credit.rel = "noopener noreferrer";
            image.alt = imageCredit.split(" · ")[0];
            image.src = imageUrl;
        } catch {
            // The image's alternative text remains available if the app cannot serve images.
        }
    }

    document.addEventListener("error", (event) => {
        if (event.target instanceof HTMLImageElement) replaceBrokenPhoto(event.target);
    }, true);
    document.querySelectorAll("img[data-itinerary-photo]").forEach((image) => {
        if (image.complete && !image.naturalWidth) replaceBrokenPhoto(image);
    });
})();
