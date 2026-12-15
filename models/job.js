const mongoose = require('mongoose');

const jobSchema = new mongoose.Schema({
    title: {
        type: String,
        required: [true, 'Position title is required'],
        trim: true,
        minlength: 3,
        maxlength: 150
    },
    slug: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
        index: true // Fast clean URL lookups for SEO & Careers page
    },
    department: {
        type: String,
        trim: true,
        maxlength: 100,
        default: 'General Legal',
        index: true
    },
    location: {
        type: String,
        trim: true,
        maxlength: 150,
        default: 'Greater Noida West'
    },
    workMode: {
        type: String,
        trim: true,
        maxlength: 50,
        default: 'On-site' // On-site, Hybrid, or Remote (helps Google Jobs & AI search)
    },
    employmentType: {
        type: String,
        trim: true,
        maxlength: 50,
        default: 'Full-time' // Full-time, Part-time, Internship, Contract
    },
    experienceLevel: {
        type: String,
        trim: true,
        maxlength: 80,
        default: '0-2 Years (Fresher)'
    },
    description: {
        type: String,
        required: [true, 'Job description is required'],
        trim: true,
        maxlength: 10000
    },
    requirements: {
        type: String,
        trim: true,
        maxlength: 5000,
        default: ''
    },
    salaryRange: {
        type: String,
        trim: true,
        maxlength: 100,
        default: 'Not disclosed'
    },
    applicationEmail: {
        type: String,
        trim: true,
        lowercase: true,
        maxlength: 120,
        default: 'legal@lawwheelsservices.co.in'
    },
    validThrough: {
        type: Date,
        default: null // Optional expiry date for Google Jobs (JobPosting) JSON-LD Schema
    },
    isActive: {
        type: Boolean,
        default: true,
        index: true
    }
}, {
    timestamps: true // Automatically manages createdAt and updatedAt
});

// CTO Optimization: Compound indexes aligned with server.js routes
// 1. Public Careers feed: Job.find({ isActive: true }).sort({ createdAt: -1 })
jobSchema.index({ isActive: 1, createdAt: -1 });
// 2. Single vacancy lookup: Job.findOne({ slug, isActive: true })
jobSchema.index({ slug: 1, isActive: 1 });
// 3. Admin vacancy list: Job.find().sort({ createdAt: -1 })
jobSchema.index({ createdAt: -1 });

// Prevent OverwriteModelError during hot-reloads or serverless reuse
module.exports = mongoose.models.Job || mongoose.model('Job', jobSchema);
