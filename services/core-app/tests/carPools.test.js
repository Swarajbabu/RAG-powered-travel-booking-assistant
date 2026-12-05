const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const User = require("../models/user");
const CarPool = require("../models/carPool");

let mongoServer;
let app;

beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    process.env.MONGODB_ATLAS = uri;
    process.env.SECRET = "yoursupersecrettestkeyfortesting";
    process.env.NODE_ENV = "test";

    await mongoose.connect(uri);
    app = require("../app");
});

afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
});

describe("Car-pool trips", () => {
    let driverCookie;
    let passengerCookie;
    let driver;

    beforeEach(async () => {
        await CarPool.deleteMany({});
        await User.deleteMany({});

        const driverSignup = await request(app).post("/signup").type("form").send({
            username: "car_driver",
            email: "car_driver@example.com",
            password: "password123"
        });
        driverCookie = driverSignup.headers["set-cookie"];

        const passengerSignup = await request(app).post("/signup").type("form").send({
            username: "car_passenger",
            email: "car_passenger@example.com",
            password: "password123"
        });
        passengerCookie = passengerSignup.headers["set-cookie"];

        await User.updateMany({}, { emailVerified: true });
        driver = await User.findOne({ username: "car_driver" });
    });

    test("two travelers cannot reserve the same remaining seat", async () => {
        const other = await request(app).post("/signup").type("form").send({
            username: "second_passenger", email: "second@example.test", password: "password123"
        });
        await User.updateOne({ username: "second_passenger" }, { $set: { emailVerified: true } });
        const trip = await CarPool.create({
            driver: driver._id,
            origin: "Hyderabad",
            destination: "Warangal",
            departureAt: new Date(Date.now() + 86400000),
            availableSeats: 1
        });
        const requestSeat = (cookie) => request(app).post(`/car-pools/${trip._id}/join`)
            .set("Cookie", cookie).type("form").send({ requestMessage: "One seat, please." });

        const responses = await Promise.all([requestSeat(passengerCookie), requestSeat(other.headers["set-cookie"])]);
        expect(responses.map((response) => response.status)).toEqual([302, 302]);
        const saved = await CarPool.findById(trip._id);
        expect(saved.passengers.filter((passenger) => passenger.status === "pending")).toHaveLength(1);
    });

    test("supports posting, filtering, joining, chat, approval, and mutual contact sharing", async () => {
        const departureAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
        const createResponse = await request(app)
            .post("/car-pools")
            .set("Cookie", driverCookie)
            .type("form")
            .send({
                "trip[origin]": "Hyderabad",
                "trip[destination]": "Warangal",
                "trip[departureAt]": departureAt,
                "trip[availableSeats]": 1,
                "trip[pricePerSeat]": 300,
                "trip[vehicle]": "Sedan"
            });

        expect(createResponse.status).toBe(302);
        const trip = await CarPool.findOne({ driver: driver._id });
        expect(trip).toBeTruthy();

        const filtered = await request(app).get("/car-pools?origin=Hyderabad&destination=Warangal");
        expect(filtered.status).toBe(200);
        expect(filtered.text).toContain("Hyderabad");
        expect(filtered.text).toContain("Warangal");

        const joinResponse = await request(app)
            .post(`/car-pools/${trip._id}/join`)
            .set("Cookie", passengerCookie)
            .type("form")
            .send({ requestMessage: "I would like to join." });
        expect(joinResponse.status).toBe(302);

        const chatResponse = await request(app)
            .post(`/car-pools/${trip._id}/messages`)
            .set("Cookie", passengerCookie)
            .type("form")
            .send({ message: "What time should we meet?" });
        expect(chatResponse.status).toBe(302);

        const jsonChatResponse = await request(app)
            .post(`/car-pools/${trip._id}/messages`)
            .set("Cookie", driverCookie)
            .set("Accept", "application/json")
            .send({ message: "hi" });
        expect(jsonChatResponse.status).toBe(201);
        expect(jsonChatResponse.body.message.text).toBe("hi");

        const syncResponse = await request(app)
            .get(`/car-pools/${trip._id}/sync`)
            .set("Cookie", passengerCookie);
        expect(syncResponse.status).toBe(200);
        expect(syncResponse.body.canChat).toBe(true);
        expect(syncResponse.body.messages.map((m) => m.text)).toEqual([
            "What time should we meet?",
            "hi"
        ]);

        const joinedTrip = await CarPool.findById(trip._id);
        const passenger = joinedTrip.passengers[0];
        const approvalResponse = await request(app)
            .patch(`/car-pools/${trip._id}/passengers/${passenger._id}`)
            .set("Cookie", driverCookie)
            .send({ status: "accepted" });
        expect(approvalResponse.status).toBe(302);

        const privateTripPage = await request(app)
            .get(`/car-pools/${trip._id}`)
            .set("Cookie", passengerCookie);
        expect(privateTripPage.status).toBe(200);
        expect(privateTripPage.text).not.toContain(driver.email);

        await request(app)
            .post(`/car-pools/${trip._id}/contact`)
            .set("Cookie", driverCookie)
            .type("form")
            .send({ shareContact: "true" });
        await request(app)
            .post(`/car-pools/${trip._id}/contact`)
            .set("Cookie", passengerCookie)
            .type("form")
            .send({ shareContact: "true" });

        const sharedTripPage = await request(app)
            .get(`/car-pools/${trip._id}`)
            .set("Cookie", passengerCookie);
        expect(sharedTripPage.status).toBe(200);
        expect(sharedTripPage.text).toContain(driver.email);
        expect(sharedTripPage.text).toContain("What time should we meet?");

        await request(app)
            .post(`/car-pools/${trip._id}/contact`)
            .set("Cookie", driverCookie)
            .type("form")
            .send({ shareContact: "false" });
        const revokedTripPage = await request(app)
            .get(`/car-pools/${trip._id}`)
            .set("Cookie", passengerCookie);
        expect(revokedTripPage.text).not.toContain(driver.email);
    });
});
