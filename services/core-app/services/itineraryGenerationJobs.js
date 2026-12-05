const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const ExpressError = require("../utils/ExpressError");

const ALLOWED_STAGE_STATUSES = new Set(["running", "completed", "partial", "unavailable"]);
const JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function serializeGenerationJob(job) {
    return {
        id: job._id.toString(),
        destination: job.plannerRequest.destination,
        status: job.status,
        progressPercent: job.progressPercent,
        currentStage: job.currentStage,
        orchestration: job.orchestration || null,
        stages: job.stages.map((stage) => ({
            key: stage.key,
            title: stage.title,
            status: stage.status,
            progressPercent: stage.progressPercent,
            message: stage.message,
            durationMs: stage.durationMs
        })),
        itineraryUrl: job.itinerary ? `/itineraries/${job.itinerary}` : null,
        errorMessage: job.errorMessage,
        updatedAt: job.updatedAt
    };
}

async function updateGenerationProgress(jobId, progress) {
    const { stage, status, progressPercent, message, durationMs, orchestration } = progress;
    const job = await ItineraryGenerationJob.findById(jobId);
    if (!job) {
        throw new ExpressError(404, "Itinerary generation job not found.");
    }

    const stageUpdate = job.stages.find((item) => item.key === stage);
    if (!stageUpdate || !ALLOWED_STAGE_STATUSES.has(status)) {
        throw new ExpressError(400, "Invalid itinerary generation progress update.");
    }
    if (!Number.isInteger(progressPercent) || progressPercent < 0 || progressPercent > 98) {
        throw new ExpressError(400, "Progress percentage must be an integer from 0 to 98.");
    }
    if (typeof message !== "string" || message.trim().length === 0 || message.length > 200) {
        throw new ExpressError(400, "Progress message must contain 1 to 200 characters.");
    }
    if (durationMs !== undefined && durationMs !== null &&
        (!Number.isInteger(durationMs) || durationMs < 0)) {
        throw new ExpressError(400, "Progress duration must be a non-negative integer.");
    }
    if (["completed", "failed"].includes(job.status)) {
        return serializeGenerationJob(job);
    }

    const isStaleRegression = progressPercent < job.progressPercent;
    job.status = "running";
    if (!isStaleRegression) {
        job.currentStage = stage;
        job.progressPercent = progressPercent;
    }
    stageUpdate.status = status;
    stageUpdate.progressPercent = progressPercent;
    stageUpdate.message = message.trim();
    stageUpdate.durationMs = durationMs ?? null;
    stageUpdate.updatedAt = new Date();
    if (!isStaleRegression && orchestration && typeof orchestration === "object") {
        job.orchestration = {
            ...(job.orchestration || {}),
            ...orchestration
        };
        job.markModified("orchestration");
    }
    await job.save();
    return serializeGenerationJob(job);
}

async function markGenerationJobFailed(job, message) {
    job.status = "failed";
    job.errorMessage = message;
    const currentStage = job.stages.find((stage) => stage.key === job.currentStage);
    if (currentStage) {
        currentStage.status = "failed";
        currentStage.message = message;
        currentStage.updatedAt = new Date();
    }
    job.expiresAt = new Date(Date.now() + JOB_RETENTION_MS);
    await job.save();
}

module.exports = {
    JOB_RETENTION_MS,
    markGenerationJobFailed,
    serializeGenerationJob,
    updateGenerationProgress
};
