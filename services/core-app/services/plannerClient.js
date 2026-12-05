const http = require("node:http");
const https = require("node:https");
const logger = require("../config/logger");

function requestPlannerService(url, options) {
    const target = new URL(url);
    const transport = target.protocol === "https:" ? https : target.protocol === "http:" ? http : null;
    if (!transport) {
        return Promise.reject(new Error("Planner service URL must use HTTP or HTTPS."));
    }

    return new Promise((resolve, reject) => {
        const request = transport.request(target, {
            method: options.method,
            headers: {
                ...options.headers,
                "Content-Length": Buffer.byteLength(options.body)
            }
        }, (response) => {
            const chunks = [];
            response.on("data", (chunk) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => {
                const status = response.statusCode || 502;
                const body = Buffer.concat(chunks).toString("utf8");
                resolve({
                    status,
                    ok: status >= 200 && status < 300,
                    json: async () => JSON.parse(body)
                });
            });
        });

        const abortRequest = () => {
            const error = new Error("Planner service request was aborted.");
            error.name = "AbortError";
            request.destroy(error);
        };
        const removeAbortListener = () => options.signal.removeEventListener("abort", abortRequest);

        request.on("error", (error) => {
            removeAbortListener();
            reject(error);
        });
        request.on("close", removeAbortListener);
        if (options.signal.aborted) {
            abortRequest();
            return;
        }
        options.signal.addEventListener("abort", abortRequest, { once: true });
        request.end(options.body);
    });
}

async function generate(request, { jobId, attemptId } = {}) {
    const serviceUrl = process.env.PLANNER_SERVICE_URL;
    const serviceSecret = process.env.PLANNER_SERVICE_SECRET;
    if (!serviceUrl || !serviceSecret) {
        return {
            status: 503,
            error: "The itinerary planner is not configured."
        };
    }

    const timeoutMs = Number.parseInt(process.env.PLANNER_REQUEST_TIMEOUT_MS || "600000", 10);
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
        const requestFn = process.env.NODE_ENV === "test" ? fetch : requestPlannerService;
        const response = await requestFn(`${serviceUrl.replace(/\/$/, "")}/plan`, {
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
        const errorCode = error.cause?.code || error.code || error.name || "unknown";
        logger.error(`Planner service connection failed (${errorCode}).`);
        return {
            status: 502,
            error: "The itinerary planner is temporarily unavailable."
        };
    } finally {
        clearTimeout(timeout);
    }
}

module.exports = { generate, requestPlannerService };
