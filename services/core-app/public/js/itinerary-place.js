(() => {
    const switcher = document.querySelector("[data-place-switcher]");
    if (switcher) {
        const daySelect = document.getElementById("placeNavDaySelect");
        const stopSelect = document.getElementById("placeNavStopSelect");
        const summaryEl = switcher.querySelector("[data-place-switcher-summary]");
        const itineraryId = switcher.dataset.itineraryId || "";
        const currentDay = Number(switcher.dataset.currentDay);
        const currentOrder = Number(switcher.dataset.currentOrder);
        let navDays = [];
        try {
            navDays = JSON.parse(switcher.dataset.navDays || "[]");
        } catch {
            navDays = [];
        }

        const navigateToPlace = (dayNumber, stopOrder) => {
            if (!itineraryId || !dayNumber || !stopOrder) return;
            window.location.assign(`/itineraries/${encodeURIComponent(itineraryId)}/days/${encodeURIComponent(dayNumber)}/stops/${encodeURIComponent(stopOrder)}`);
        };

        const populateStopsForDay = (dayNumber) => {
            if (!stopSelect) return;
            const dayEntry = navDays.find((d) => Number(d.dayNumber) === Number(dayNumber));
            const stops = dayEntry && Array.isArray(dayEntry.stops) ? dayEntry.stops : [];
            stopSelect.innerHTML = "";

            if (Number(dayNumber) !== currentDay && stops.length > 0) {
                const promptOption = document.createElement("option");
                promptOption.value = "";
                promptOption.textContent = `Choose a place in Day ${dayNumber} (${stops.length})…`;
                promptOption.selected = true;
                stopSelect.appendChild(promptOption);
            }

            stops.forEach((s) => {
                const option = document.createElement("option");
                option.value = String(s.order);
                const suffix = s.optional
                    ? " (Optional)"
                    : (s.arrivalTime ? ` (${s.arrivalTime})` : "");
                option.textContent = `#${s.order} · ${s.name}${suffix}`;
                if (Number(dayNumber) === currentDay && Number(s.order) === currentOrder) {
                    option.selected = true;
                }
                stopSelect.appendChild(option);
            });

            if (summaryEl) {
                if (Number(dayNumber) === currentDay) {
                    const activeStop = stops.find((s) => Number(s.order) === currentOrder);
                    summaryEl.textContent = activeStop
                        ? `Viewing Day ${dayNumber} · #${activeStop.order} ${activeStop.name}. Pick any day and place below to view its schedule, facts, and nearby picks.`
                        : `Viewing Day ${dayNumber}.`;
                } else {
                    summaryEl.textContent = `Day ${dayNumber} has ${stops.length} ${stops.length === 1 ? "place" : "places"}. Select a place below to open its full details.`;
                }
            }
        };

        if (daySelect && stopSelect) {
            daySelect.addEventListener("change", () => {
                populateStopsForDay(Number(daySelect.value));
            });

            stopSelect.addEventListener("change", () => {
                const selectedDay = Number(daySelect.value);
                const selectedOrder = Number(stopSelect.value);
                if (!selectedOrder) return;
                if (selectedDay !== currentDay || selectedOrder !== currentOrder) {
                    navigateToPlace(selectedDay, selectedOrder);
                }
            });
        }
    }

    const grid = document.querySelector("[data-rec-grid]");
    const tabButtons = Array.from(document.querySelectorAll("[data-rec-filter]"));
    const cards = Array.from(document.querySelectorAll("[data-rec-grid] [data-rec-category]"));
    const statusEl = document.querySelector("[data-rec-status]");

    if (!grid || !tabButtons.length || !cards.length) return;

    let activeCategory = "all";

    function applyFilter(nextCategory) {
        activeCategory = nextCategory || "all";

        let visiblePosition = 0;
        cards.forEach((card) => {
            const isVisible = activeCategory === "all" || card.dataset.recCategory === activeCategory;
            card.hidden = !isVisible;
            if (isVisible) {
                visiblePosition += 1;
                card.dataset.recPos = String(visiblePosition);
            } else {
                delete card.dataset.recPos;
            }
        });

        grid.dataset.recCount = String(visiblePosition);

        if (statusEl) {
            statusEl.textContent = `Showing ${visiblePosition} ${visiblePosition === 1 ? "recommendation" : "recommendations"}`;
        }

        tabButtons.forEach((button) => {
            const isSelected = button.dataset.recFilter === activeCategory;
            button.classList.toggle("is-active", isSelected);
            button.classList.remove("is-default");
            button.setAttribute("aria-pressed", String(isSelected));
        });
    }

    tabButtons.forEach((button) => {
        button.addEventListener("click", () => {
            const category = button.dataset.recFilter || "all";
            if (category === "all") {
                applyFilter("all");
                return;
            }
            applyFilter(activeCategory === category ? "all" : category);
        });
    });
})();
