jest.mock("../models/itineraryGenerationJob", () => ({
    findById: jest.fn()
}));

const ItineraryGenerationJob = require("../models/itineraryGenerationJob");
const {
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

        expect(serializeGenerationJob(job).itineraryUrl).toBe("/itineraries/itinerary-id");
    });
});
