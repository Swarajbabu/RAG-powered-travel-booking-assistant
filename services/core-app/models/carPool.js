const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const passengerSchema = new Schema({
    user: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    status: {
        type: String,
        enum: ["pending", "accepted", "rejected"],
        default: "pending"
    },
    requestMessage: {
        type: String,
        maxlength: 300,
        default: ""
    },
    contactSharedAt: {
        type: Date,
        default: null
    },
    requestedAt: {
        type: Date,
        default: Date.now
    }
});

const messageSchema = new Schema({
    sender: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    text: {
        type: String,
        required: true,
        trim: true,
        maxlength: 500
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
});

const carPoolSchema = new Schema({
    driver: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true
    },
    origin: {
        type: String,
        required: true,
        trim: true,
        maxlength: 150
    },
    destination: {
        type: String,
        required: true,
        trim: true,
        maxlength: 150
    },
    departureAt: {
        type: Date,
        required: true
    },
    availableSeats: {
        type: Number,
        required: true,
        min: 1,
        max: 8
    },
    pricePerSeat: {
        type: Number,
        default: 0,
        min: 0
    },
    vehicle: {
        type: String,
        trim: true,
        maxlength: 100,
        default: ""
    },
    note: {
        type: String,
        trim: true,
        maxlength: 500,
        default: ""
    },
    status: {
        type: String,
        enum: ["open", "cancelled", "completed"],
        default: "open"
    },
    driverContactSharedAt: {
        type: Date,
        default: null
    },
    passengers: [passengerSchema],
    messages: [messageSchema],
    createdAt: {
        type: Date,
        default: Date.now
    }
});

carPoolSchema.index({ status: 1, departureAt: 1 });
carPoolSchema.index({ driver: 1, createdAt: -1 });
carPoolSchema.index({ "passengers.user": 1 });

module.exports = mongoose.model("CarPool", carPoolSchema);
