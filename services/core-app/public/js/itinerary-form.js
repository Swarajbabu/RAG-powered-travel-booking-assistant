(() => {
    const form = document.getElementById("itineraryGeneratorForm");
    if (!form) return;

    const countModeSelect = document.getElementById("countMode");
    const daysInput = document.getElementById("days");
    const placesPerDayGroup = document.getElementById("placesPerDayGroup");
    const totalPlacesGroup = document.getElementById("totalPlacesGroup");
    const placesPerDayInput = document.getElementById("placesPerDay");
    const totalPlacesInput = document.getElementById("totalPlaces");
    const startTimeInput = document.getElementById("dailyStartTime");
    const hoursInput = document.getElementById("dailyHours");
    const submitButton = document.getElementById("generateItineraryBtn");
    const toggleAllInterestsBtn = document.getElementById("toggleAllInterestsBtn");
    const interestCheckboxes = Array.from(form.querySelectorAll('input[name="itinerary[interests][]"]'));

    function syncInterestToggleLabel() {
        if (!toggleAllInterestsBtn || !interestCheckboxes.length) return;
        const allChecked = interestCheckboxes.every((cb) => cb.checked);
        toggleAllInterestsBtn.textContent = allChecked ? "Clear all" : "Select all";
    }

    if (toggleAllInterestsBtn && interestCheckboxes.length) {
        toggleAllInterestsBtn.addEventListener("click", () => {
            const shouldCheckAll = !interestCheckboxes.every((cb) => cb.checked);
            interestCheckboxes.forEach((cb) => {
                cb.checked = shouldCheckAll;
            });
            syncInterestToggleLabel();
        });
        interestCheckboxes.forEach((cb) => cb.addEventListener("change", syncInterestToggleLabel));
        syncInterestToggleLabel();
    }

    function updatePlaceCountFields() {
        const mode = countModeSelect.value;
        const perDayActive = mode === "per_day";
        const totalActive = mode === "total";

        placesPerDayGroup.hidden = !perDayActive;
        totalPlacesGroup.hidden = !totalActive;
        placesPerDayInput.disabled = !perDayActive;
        totalPlacesInput.disabled = !totalActive;
        placesPerDayInput.required = perDayActive;
        totalPlacesInput.required = totalActive;

        const dayCount = Number(daysInput.value);
        totalPlacesInput.max = Number.isInteger(dayCount) && dayCount > 0
            ? String(dayCount * 8)
            : "56";
    }

    function updateScheduleValidity() {
        startTimeInput.setCustomValidity("");
        const [startHour, startMinute] = startTimeInput.value.split(":").map(Number);
        const startMinutes = startHour * 60 + startMinute;
        const hours = Number(hoursInput.value);
        if (
            startTimeInput.value &&
            hoursInput.value &&
            Number.isFinite(startMinutes) &&
            Number.isFinite(hours) &&
            startMinutes + hours * 60 > 24 * 60
        ) {
            startTimeInput.setCustomValidity("Start time and exploration hours cannot pass midnight.");
        }
    }

    countModeSelect.addEventListener("change", updatePlaceCountFields);
    daysInput.addEventListener("input", updatePlaceCountFields);
    startTimeInput.addEventListener("input", updateScheduleValidity);
    hoursInput.addEventListener("input", updateScheduleValidity);
    updatePlaceCountFields();

    form.addEventListener("submit", (event) => {
        updateScheduleValidity();
        form.classList.add("was-validated");

        if (!form.checkValidity()) {
            event.preventDefault();
            event.stopPropagation();
            const invalidField = form.querySelector(":invalid");
            if (invalidField) {
                invalidField.focus();
            }
            return;
        }

        submitButton.disabled = true;
        submitButton.innerHTML = '<span>Building your itinerary...</span><span class="spinner-border spinner-border-sm" aria-hidden="true"></span>';
    });
})();
