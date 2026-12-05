jest.mock("../models/itineraryGenerationJob", () => ({
    findById: jest.fn()
}));

const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const {
    markGenerationJobFailed,
    serializeGenerationJob,
    updateGenerationProgress
} = require("../services/itineraryGenerationJobs");

function createJob() {
    const stage = {
        key: "place_meal_recommendations",
        title: "Finding places and meals",
        status: "pending",
        progressPercent: 0,
        message: "",
        durationMs: null,
        updatedAt: null
    };
    return {
        _id: { toString: () => "job-id" },
        plannerRequest: { destination: "Varanasi" },
        status: "queued",
        progressPercent: 0,
        currentStage: "request_validation",
        stages: [stage],
        itinerary: null,
        errorMessage: "",
        updatedAt: new Date("2025-01-01T00:00:00Z"),
        save: jest.fn().mockResolvedValue(undefined)
    };
}

describe("itinerary generation job progress", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test("persists validated stage updates and returns a safe public snapshot", async () => {
        const job = createJob();
        ItineraryGenerationJob.findById.mockResolvedValue(job);

        const status = await updateGenerationProgress("job-id", {
            stage: "place_meal_recommendations",
            status: "running",
            progressPercent: 12,
            message: "Generating attraction and meal suggestions."
        });

        expect(job.status).toBe("running");
        expect(job.progressPercent).toBe(12);
        expect(job.currentStage).toBe("place_meal_recommendations");
        expect(job.stages[0].status).toBe("running");
        expect(job.save).toHaveBeenCalledTimes(1);
        expect(status).toMatchObject({
            id: "job-id",
            destination: "Varanasi",
            progressPercent: 12,
            stages: [{
                key: "place_meal_recommendations",
                status: "running",
                message: "Generating attraction and meal suggestions."
            }]
        });
        expect(status).not.toHaveProperty("plannerRequest");
        expect(status).not.toHaveProperty("user");
    });

    test("rejects progress values outside the supported stage contract", async () => {
        const job = createJob();
        ItineraryGenerationJob.findById.mockResolvedValue(job);

        await expect(updateGenerationProgress("job-id", {
            stage: "place_meal_recommendations",
            status: "running",
            progressPercent: 101,
            message: "Generating suggestions."
        })).rejects.toThrow("Progress percentage must be an integer from 0 to 98.");
        expect(job.save).not.toHaveBeenCalled();
    });

    test("serializes completed itineraries as owner-safe links", () => {
        const job = createJob();
        job.status = "completed";
        job.itinerary = { toString: () => "itinerary-id" };
        job.stages[0].status = "completed";

        expect(serializeGenerationJob(job).itineraryUrl).toBe("/itineraries/itinerary-id");
        expect(serializeGenerationJob(job).status).toBe("completed");
    });

    test("does not serialize a completed job with unfinished agents as successful", () => {
        const job = createJob();
        job.status = "completed";
        job.itinerary = { toString: () => "itinerary-id" };
        job.orchestration = {
            totalPlaces: 8,
            completedPlaces: 1,
            failedPlaces: 7,
            pendingPlaces: 0,
            runningPlaces: 0
        };

        const status = serializeGenerationJob(job);
        expect(status.status).toBe("failed");
        expect(status.itineraryUrl).toBeNull();
        expect(status.errorMessage).toMatch(/incomplete progress data/);
    });

    test("does not leave a running stage visible after generation has failed", () => {
        const job = createJob();
        job.status = "failed";
        job.currentStage = "place_meal_recommendations";
        job.errorMessage = "Itinerary generation took too long. Please try again.";
        job.stages[0].status = "running";

        const status = serializeGenerationJob(job);
        expect(status.status).toBe("failed");
        expect(status.stages[0]).toMatchObject({
            status: "failed",
            message: job.errorMessage
        });
    });

    test("persists all active stages as failed when the job stops", async () => {
        const job = createJob();
        job.status = "running";
        job.currentStage = "place_meal_recommendations";
        job.stages[0].status = "running";
        job.stages.push({
            key: "image_enrichment",
            status: "running",
            message: "Resolving images.",
            updatedAt: null
        });
        job.stages.push({
            key: "schedule_and_estimate_costs",
            status: "pending",
            message: "",
            updatedAt: null
        });

        await markGenerationJobFailed(job, "Generation timed out.");

        expect(job.status).toBe("failed");
        expect(job.stages.map((stage) => stage.status)).toEqual(["failed", "failed", "pending"]);
        expect(job.stages[0].message).toBe("Generation timed out.");
        expect(job.stages[1].message).toBe("Generation stopped before this stage completed.");
        expect(job.save).toHaveBeenCalledTimes(1);
    });
});
