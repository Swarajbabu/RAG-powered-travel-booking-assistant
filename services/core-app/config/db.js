const mongoose = require("mongoose");
const logger = require("./logger");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const connectDB = async (retries = 5, delay = 2000) => {
    const dbUrl = process.env.MONGODB_ATLAS;
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            await mongoose.connect(dbUrl, {
                serverSelectionTimeoutMS: 15000,
            });
            const topology = await mongoose.connection.db.admin().command({ hello: 1 });
            if (!topology.setName && topology.msg !== "isdbgrid") {
                await mongoose.disconnect();
                throw new Error("Reservations and itinerary jobs require a MongoDB replica set or sharded cluster.");
            }
            logger.info("Connected to MongoDB database.");
            return;
        } catch (err) {
            logger.warn(`MongoDB connection attempt ${attempt}/${retries} failed: ${err.message}`);
            if (attempt === retries) {
                throw err;
            }
            logger.info(`Retrying MongoDB connection in ${delay / 1000}s...`);
            await sleep(delay);
        }
    }
};

module.exports = connectDB;
