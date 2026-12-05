(() => {
    const root = document.getElementById("itineraryGenerationProgress");
    if (!root) return;

    const messageElement = root.querySelector("[data-generation-message]");
    const connectionElement = root.querySelector("[data-generation-connection]");
    const spinnerElement = root.querySelector("[data-generation-spinner]");
    const progressElement = root.querySelector("[data-generation-progress]");
    const percentElement = root.querySelector("[data-progress-percent]");
    const progressLabel = root.querySelector("[data-progress-label]");
    const errorPanel = root.querySelector("[data-generation-error]");
    const errorMessage = root.querySelector("[data-generation-error-message]");
    const resultLink = root.querySelector("[data-generation-result]");
    const eventSource = typeof EventSource === "function"
        ? new EventSource(root.dataset.eventsUrl)
        : null;
    let pollingTimer = null;
    let finished = false;

    const agentsContainer = root.querySelector("[data-orch-agents]");

    const renderActiveAgents = (orch, activeStage, jobStatus) => {
        if (!agentsContainer) return;
        let agents = Array.isArray(orch?.activeAgents) ? orch.activeAgents.filter(Boolean) : [];
        if (agents.length === 0 && Array.isArray(orch?.activeWorkers) && orch.activeWorkers.length > 0) {
            agents = orch.activeWorkers.map((worker) => {
                const label = String(worker.workerId || "worker").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
                return {
                    name: `Place Research ${label}`,
                    detail: `Researching ${worker.placeName || "place"} (Day ${worker.dayNumber || 1})`,
                    status: worker.status || "running"
                };
            });
        }
        if (agents.length === 0) {
            agents = [{
                name: activeStage ? activeStage.title : "Multi-Agent Planner",
                detail: orch?.phaseLabel || (jobStatus === "completed" ? "All agents completed" : "Working on your itinerary"),
                status: jobStatus === "completed" ? "completed" : jobStatus === "failed" ? "failed" : "running"
            }];
        }

        const fragment = document.createDocumentFragment();
        for (const agent of agents) {
            const pill = document.createElement("div");
            const state = agent.status || "running";
            pill.className = `wl-active-agent is-${state}`;

            const dot = document.createElement("span");
            dot.className = "wl-active-agent__dot";
            dot.setAttribute("aria-hidden", "true");
            pill.appendChild(dot);

            const name = document.createElement("span");
            name.className = "wl-active-agent__name";
            name.textContent = agent.name || "Planner Agent";
            pill.appendChild(name);

            if (agent.detail) {
                const detail = document.createElement("span");
                detail.className = "wl-active-agent__detail";
                detail.textContent = agent.detail;
                pill.appendChild(detail);
            }
            fragment.appendChild(pill);
        }
        agentsContainer.replaceChildren(fragment);
    };

    const renderStatus = (status) => {
        const progress = Math.max(0, Math.min(100, Number(status.progressPercent) || 0));
        progressElement.setAttribute("aria-valuenow", String(progress));
        progressElement.querySelector("span").style.width = `${progress}%`;
        percentElement.textContent = String(progress);

        const stages = Array.isArray(status.stages) ? status.stages : [];
        const orch = status.orchestration || {};
        const hasResearchCountMismatch = Number(orch.totalPlaces) > 0 &&
            Number(orch.completedPlaces || 0) !== Number(orch.totalPlaces);
        const hasUnfinishedResearch = Number(orch.failedPlaces || 0) > 0 ||
            Number(orch.pendingPlaces || 0) > 0 || Number(orch.runningPlaces || 0) > 0;
        const unfinishedStage = stages.find((stage) =>
            ["running", "pending", "failed"].includes(stage.status)
        );
        const inconsistentCompletion = (status.status === "completed" ||
            orch.phaseLabel === "Completion check failed") &&
            (!status.itineraryUrl || hasResearchCountMismatch || hasUnfinishedResearch || Boolean(unfinishedStage));
        const activeStage = stages.find((stage) => stage.status === "running");
        const agentProgress = inconsistentCompletion
            ? {
                phaseLabel: "Completion check failed",
                activeAgents: [{
                    name: "Planner completion check",
                    detail: "One or more required tasks did not report successful completion.",
                    status: "failed"
                }]
            }
            : status.orchestration;

        if (agentProgress) {
            const setText = (sel, val) => {
                const el = root.querySelector(sel);
                if (el) el.textContent = String(val);
            };
            const displayedOrchestration = inconsistentCompletion ? agentProgress : orch;
            if (displayedOrchestration.phaseLabel) setText("[data-orch-phase]", displayedOrchestration.phaseLabel);
            setText("[data-orch-completed]", orch.completedPlaces || 0);
            setText("[data-orch-total]", orch.totalPlaces || 0);
            setText("[data-orch-pending]", (orch.pendingPlaces || 0) + (orch.runningPlaces || 0));
            setText("[data-orch-failed]", orch.failedPlaces || 0);
            setText("[data-orch-fixes]", orch.duplicateCorrections || 0);
            const failedWrap = root.querySelector("[data-orch-failed-wrap]");
            if (failedWrap) failedWrap.hidden = !(orch.failedPlaces > 0);
            const fixesWrap = root.querySelector("[data-orch-fixes-wrap]");
            if (fixesWrap) fixesWrap.hidden = !(orch.duplicateCorrections > 0);
        }
        renderActiveAgents(agentProgress, activeStage, status.status);

        for (const stage of stages) {
            const row = root.querySelector(`[data-stage-key="${stage.key}"]`);
            if (!row) continue;
            const displayStatus = inconsistentCompletion &&
                ["running", "pending", "failed"].includes(stage.status)
                ? "failed"
                : stage.status;
            row.className = `wl-generation-stage is-${displayStatus}`;
            row.querySelector("[data-stage-message]").textContent = inconsistentCompletion &&
                ["running", "pending", "failed"].includes(stage.status)
                ? "This stage did not complete, so this result is not considered successful."
                : stage.message || "Waiting to start";
            row.querySelector("[data-stage-state]").textContent = displayStatus;
            const icon = row.querySelector("[data-stage-icon]");
            icon.className = displayStatus === "completed"
                ? "fa-solid fa-check"
                : displayStatus === "running"
                    ? "fa-solid fa-spinner fa-spin"
                    : displayStatus === "partial" || displayStatus === "unavailable"
                        ? "fa-solid fa-circle-exclamation"
                        : displayStatus === "failed"
                            ? "fa-solid fa-xmark"
                            : "fa-solid fa-circle";
        }

        if (status.status === "completed") {
            finished = true;
            spinnerElement.hidden = true;
            if (inconsistentCompletion) {
                messageElement.textContent = "We couldn't verify that every planner task completed.";
                connectionElement.textContent = "This generation ended with incomplete progress data. Please try again.";
                if (progressLabel) progressLabel.textContent = "completion check failed";
                errorMessage.textContent = "The result did not pass the final completion check, so it has not been opened as a completed itinerary.";
                errorPanel.hidden = false;
                resultLink.hidden = true;
                if (eventSource) eventSource.close();
                return;
            }
            messageElement.textContent = "Your itinerary is ready.";
            connectionElement.textContent = "Opening your completed itinerary…";
            resultLink.href = status.itineraryUrl;
            resultLink.hidden = false;
            if (eventSource) eventSource.close();
            window.setTimeout(() => window.location.assign(status.itineraryUrl), 900);
            return;
        }
        if (status.status === "failed") {
            finished = true;
            spinnerElement.hidden = true;
            if (progressLabel) progressLabel.textContent = inconsistentCompletion
                ? "completion check failed"
                : "generation stopped";
            messageElement.textContent = inconsistentCompletion
                ? "We couldn't verify that every planner task completed."
                : "Generation stopped.";
            connectionElement.textContent = "Your trip details are still available to try again.";
            errorMessage.textContent = status.errorMessage || "Please try generating your itinerary again.";
            errorPanel.hidden = false;
            if (eventSource) eventSource.close();
            return;
        }

        messageElement.textContent = activeStage
            ? activeStage.title
            : status.status === "queued"
                ? "Getting your trip ready…"
                : "Building your itinerary…";
    };

    const pollStatus = async () => {
        if (finished) return;
        try {
            const response = await fetch(root.dataset.statusUrl, {
                headers: { Accept: "application/json" },
                cache: "no-store"
            });
            if (!response.ok) {
                throw new Error(`Progress check returned HTTP ${response.status}.`);
            }
            renderStatus(await response.json());
            if (!finished) {
                connectionElement.textContent = "Progress is updating using the status-check fallback.";
            }
        } catch (error) {
            connectionElement.textContent = `${error.message} Retrying shortly…`;
        }
        if (!finished) pollingTimer = window.setTimeout(pollStatus, 1800);
    };

    if (eventSource) {
        eventSource.addEventListener("status", (event) => {
            try {
                renderStatus(JSON.parse(event.data));
                if (!finished) {
                    connectionElement.textContent = "Live progress updates are connected.";
                }
            } catch (error) {
                connectionElement.textContent = `A progress update could not be read: ${error.message}`;
            }
        });
        eventSource.addEventListener("error", () => {
            if (finished) return;
            eventSource.close();
            connectionElement.textContent = "Live updates disconnected. Switching to status checks…";
            pollStatus();
        });
    } else {
        connectionElement.textContent = "Live updates are not available in this browser. Checking status instead…";
        pollStatus();
    }

    window.addEventListener("pagehide", () => {
        if (eventSource) eventSource.close();
        if (pollingTimer) window.clearTimeout(pollingTimer);
    });
})();
