async function generate(request, { jobId, attemptId } = {}) {
    const serviceUrl = process.env.PLANNER_SERVICE_URL;
    const serviceSecret = process.env.PLANNER_SERVICE_SECRET;
    if (!serviceUrl || !serviceSecret) {
        return {
            status: 503,
            error: "The itinerary planner is not configured."
        };
    }

    const timeoutMs = Number.parseInt(process.env.PLANNER_REQUEST_TIMEOUT_MS || "120000", 10);
    if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
        throw new Error("PLANNER_REQUEST_TIMEOUT_MS must be a positive integer.");
    }

    const headers = {
        "Content-Type": "application/json",
        "X-Service-Secret": serviceSecret
    };
    const progressCallbackUrl = process.env.PLANNER_PROGRESS_CALLBACK_URL;
    if (jobId && progressCallbackUrl) {
        let parsedCallbackUrl;
        try {
            parsedCallbackUrl = new URL(progressCallbackUrl);
        } catch {
            return {
                status: 503,
                error: "PLANNER_PROGRESS_CALLBACK_URL must be an absolute HTTP(S) URL."
            };
        }
        if (!["http:", "https:"].includes(parsedCallbackUrl.protocol)) {
            return {
                status: 503,
                error: "PLANNER_PROGRESS_CALLBACK_URL must use HTTP or HTTPS."
            };
        }
        headers["X-Progress-Callback-URL"] = parsedCallbackUrl.toString();
        headers["X-Progress-Job-Id"] = jobId;
        if (attemptId) headers["X-Progress-Attempt-Id"] = attemptId;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(`${serviceUrl.replace(/\/$/, "")}/plan`, {
            method: "POST",
            headers,
            body: JSON.stringify(request),
            signal: controller.signal
        });

        const payload = await response.json();
        if (!response.ok) {
            const detail = typeof payload.detail === "string"
                ? payload.detail
                : "The itinerary planner could not complete this request.";
            return {
                status: response.status === 422 ? 400 : 502,
                error: detail
            };
        }

        return { status: 200, plan: payload };
    } catch (error) {
        if (error.name === "AbortError" || error.name === "TimeoutError") {
            return {
                status: 504,
                error: "Itinerary generation took too long. Please try again."
            };
        }
        return {
            status: 502,
            error: "The itinerary planner is temporarily unavailable."
        };
    } finally {
        clearTimeout(timeout);
    }
}

module.exports = { generate };
