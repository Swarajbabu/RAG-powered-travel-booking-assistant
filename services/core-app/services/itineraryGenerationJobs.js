const { randomUUID } = require("node:crypto");
const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const ExpressError = require("../utils/ExpressError");

const ALLOWED_STAGE_STATUSES = new Set(["running", "completed", "partial", "unavailable"]);
const JOB_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_GENERATION_ATTEMPTS = 3;

async function claimGenerationJob(jobId) {
    const now = new Date();
    const timeout = Number.parseInt(process.env.PLANNER_REQUEST_TIMEOUT_MS, 10) || 600000;
    const leaseUntil = new Date(now.getTime() + Math.max(timeout + 60000, 120000));
    const defaults = new ItineraryGenerationJob();
    const filter = {
        status: { $in: ["queued", "running"] },
        $and: [
            { $or: [{ leaseUntil: null }, { leaseUntil: { $lte: now } }] },
            { $or: [{ attempts: { $lt: MAX_GENERATION_ATTEMPTS } }, { attempts: { $exists: false } }] }
        ]
    };
    if (jobId) filter._id = jobId;

    return ItineraryGenerationJob.findOneAndUpdate(filter, {
        $set: {
            status: "running",
            attemptId: randomUUID(),
            leaseUntil,
            progressPercent: 0,
            currentStage: "request_validation",
            stages: defaults.stages,
            orchestration: defaults.orchestration,
            errorMessage: ""
        },
        $inc: { attempts: 1, __v: 1 }
    }, { sort: { createdAt: 1 }, returnDocument: "after" });
}

function closeExhaustedGenerationJobs() {
    const now = new Date();
    return ItineraryGenerationJob.find({
        status: "running",
        attempts: { $gte: MAX_GENERATION_ATTEMPTS },
        leaseUntil: { $lte: now }
    }).then(async (jobs) => {
        await Promise.all(jobs.map((job) => markGenerationJobFailed(
            job,
            "This generation was interrupted. Please start a new itinerary."
        )));
        return { modifiedCount: jobs.length };
    });
}

function serializeGenerationJob(job) {
    const orchestration = job.orchestration || {};
    const stages = job.stages || [];
    const researchCountMismatch = Number(orchestration.totalPlaces) > 0 &&
        Number(orchestration.completedPlaces || 0) !== Number(orchestration.totalPlaces);
    const invalidCompletedSnapshot = job.status === "completed" && (
        !job.itinerary || stages.some((stage) => !["completed", "partial", "unavailable"].includes(stage.status)) ||
        Number(orchestration.failedPlaces || 0) > 0 || Number(orchestration.pendingPlaces || 0) > 0 ||
        Number(orchestration.runningPlaces || 0) > 0 || researchCountMismatch
    );
    const status = invalidCompletedSnapshot ? "failed" : job.status;
    const safeStages = stages.map((stage) => {
        if (status !== "failed" || stage.status !== "running") return stage;
        return {
            ...stage,
            status: "failed",
            message: stage.key === job.currentStage
                ? (job.errorMessage || "Generation stopped before this stage completed.")
                : "Generation stopped before this stage completed."
        };
    });
    return {
        id: job._id.toString(),
        destination: job.plannerRequest.destination,
        status,
        progressPercent: job.progressPercent,
        currentStage: job.currentStage,
        orchestration: invalidCompletedSnapshot
            ? { ...orchestration, phaseLabel: "Completion check failed" }
            : job.orchestration || null,
        stages: safeStages.map((stage) => ({
            key: stage.key,
            title: stage.title,
            status: stage.status,
            progressPercent: stage.progressPercent,
            message: stage.message,
            durationMs: stage.durationMs
        })),
        itineraryUrl: job.itinerary && !invalidCompletedSnapshot ? `/itineraries/${job.itinerary}` : null,
        errorMessage: invalidCompletedSnapshot
            ? "The generation ended with incomplete progress data. Please try again."
            : job.errorMessage,
        updatedAt: job.updatedAt
    };
}

async function saveGenerationProgress(jobId, progress, attemptId) {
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
    if ((job.attemptId || attemptId) && (job.attemptId !== attemptId || job.leaseUntil <= new Date())) {
        throw new ExpressError(409, "This generation attempt is no longer active.");
    }
    if (stageUpdate.progressPercent > progressPercent) return serializeGenerationJob(job);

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

async function updateGenerationProgress(jobId, progress, attemptId) {
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            return await saveGenerationProgress(jobId, progress, attemptId);
        } catch (error) {
            if (error.name !== "VersionError" || attempt === 2) throw error;
        }
    }
}

async function markGenerationJobFailed(job, message) {
    const safeMessage = String(message || "Unable to complete itinerary generation.").slice(0, 500);
    for (let attempt = 0; attempt < 3; attempt += 1) {
        const target = attempt === 0
            ? job
            : await require("../models/itineraryGenerationJob").findById(job._id);
        if (!target || target.status === "completed") return;
        target.status = "failed";
        target.leaseUntil = null;
        target.errorMessage = safeMessage;
        const currentStage = target.stages.find((stage) => stage.key === target.currentStage);
        if (currentStage) {
            currentStage.status = "failed";
            currentStage.message = safeMessage;
            currentStage.updatedAt = new Date();
        }
        for (const stage of target.stages) {
            if (stage.status !== "running") continue;
            stage.status = "failed";
            stage.message = stage.key === target.currentStage
                ? safeMessage
                : "Generation stopped before this stage completed.";
            stage.updatedAt = new Date();
        }
        target.expiresAt = new Date(Date.now() + JOB_RETENTION_MS);
        try {
            await target.save();
            return;
        } catch (error) {
            if (error.name !== "VersionError" || attempt === 2) throw error;
        }
    }
}

module.exports = {
    JOB_RETENTION_MS,
    claimGenerationJob,
    closeExhaustedGenerationJobs,
    markGenerationJobFailed,
    serializeGenerationJob,
    updateGenerationProgress
};
