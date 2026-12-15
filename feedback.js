const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const feedbackSchema = new Schema({
    clientName: {
        type: String,
        required: [true, 'Client name is required'],
        trim: true,
        minlength: 2,
        maxlength: 100
    },
    address: {
        type: String,
        trim: true,
        maxlength: 150,
        default: ''
    },
    occupation: {
        type: String,
        trim: true,
        maxlength: 100,
        default: ''
    },
    serviceTaken: {
        type: String,
        required: [true, 'Service taken is required'],
        trim: true,
        maxlength: 150
    },
    feedbackContent: {
        type: String,
        required: [true, 'Feedback content is required'],
        trim: true,
        minlength: 5,
        maxlength: 1500 // Prevents database bloat / spam payloads on public form
    },
    rating: {
        type: Number,
        min: 1,
        max: 5,
        default: 5 // Enables Google Review & AggregateRating JSON-LD Schema
    },
    isApproved: {
        type: Boolean,
        default: false, // CRUCIAL: Must stay false until Admin approves
        index: true
    },
    isFeatured: {
        type: Boolean,
        default: false // Future-ready: Pin top client endorsements on Homepage
    }
}, {
    timestamps: true
});

// CTO Optimization: Matches server.js queries ({ isApproved: true/false }).sort({ createdAt: -1 })
feedbackSchema.index({ isApproved: 1, createdAt: -1 });
feedbackSchema.index({ isApproved: 1, isFeatured: -1, createdAt: -1 });

const Feedback = mongoose.model('Feedback', feedbackSchema);
module.exports = Feedback;
