const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const auditLogSchema = new Schema({
    admin: {
        type: Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true
    },
    action: {
        type: String,
        required: true,
        trim: true,
        maxlength: 100,
        index: true
    },
    targetModel: {
        type: String,
        required: true,
        enum: ["User", "Listing", "Booking", "Review", "RoomSharePool", "CarPool", "Itinerary", "System"]
    },
    targetId: {
        type: Schema.Types.ObjectId,
        default: null
    },
    reason: {
        type: String,
        trim: true,
        maxlength: 400,
        default: ""
    },
    metadata: {
        type: Schema.Types.Mixed,
        default: {}
    }
}, { timestamps: true });

auditLogSchema.index({ createdAt: -1 });

module.exports = mongoose.models.AuditLog || mongoose.model("AuditLog", auditLogSchema);
