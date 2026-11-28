"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const user_service_1 = __importDefault(require("./user.service"));
const Middlewares_1 = require("../../Middlewares");
const auth_middleware_1 = require("../../Middlewares/auth.middleware");
const upload_middleware_1 = require("../../Middlewares/upload.middleware");
const validation_middleware_1 = __importDefault(require("../../Middlewares/validation.middleware"));
const user_validators_1 = require("../../Validators/user.validators");
const exceptions_1 = require("../../Common/Utils/Errors/exceptions");
const socket_service_1 = require("../../Common/Services/socket.service");
const user_model_1 = __importDefault(require("../../DB/Models/user.model"));
const userController = (0, express_1.Router)();
userController.get('/search', auth_middleware_1.authenticate, (0, validation_middleware_1.default)(user_validators_1.SearchUsersSchema), (0, Middlewares_1.responseFormatter)((req, res) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b;
    const q = String(req.query.q);
    const page = Number((_a = req.query.page) !== null && _a !== void 0 ? _a : 1);
    const limit = Number((_b = req.query.limit) !== null && _b !== void 0 ? _b : 20);
    const result = yield user_service_1.default.searchUsers(q, req.user._id.toString(), page, limit);
    return {
        message: "Users fetched successfully",
        data: result.users,
        meta: { statusCode: 200, pagination: result.pagination }
    };
})));
// GET: Fetch public profile of another user by ID
userController.get('/profile/:userId', auth_middleware_1.authenticate, (0, Middlewares_1.responseFormatter)((req, res, _next) => __awaiter(void 0, void 0, void 0, function* () {
    const targetUserId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
    const result = yield user_service_1.default.getPublicProfile(targetUserId);
    return {
        message: "Public profile fetched successfully",
        data: result,
        meta: { statusCode: 200 }
    };
})));
// GET: Fetch logged-in user's profile
userController.get('/profile', auth_middleware_1.authenticate, (0, Middlewares_1.responseFormatter)((req, res, _next) => __awaiter(void 0, void 0, void 0, function* () {
    const result = yield user_service_1.default.getUserProfile(req.user._id.toString());
    return {
        message: "Profile fetched successfully",
        data: result,
        meta: { statusCode: 200 }
    };
})));
userController.get('/:userId', auth_middleware_1.authenticate, (0, Middlewares_1.responseFormatter)((req, res) => __awaiter(void 0, void 0, void 0, function* () {
    const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
    const result = yield user_service_1.default.getPublicProfile(userId);
    return {
        message: "User profile fetched successfully",
        data: result,
        meta: { statusCode: 200 }
    };
})));
// POST: Upload Avatar
userController.post('/upload-avatar', auth_middleware_1.authenticate, upload_middleware_1.uploadProfile.single('profilePicture'), (0, Middlewares_1.responseFormatter)((req, res, _next) => __awaiter(void 0, void 0, void 0, function* () {
    if (!req.file) {
        throw new Error("No image file provided.");
    }
    const imageUrl = req.file.path;
    const updatedUser = yield user_model_1.default.findByIdAndUpdate(req.user._id, { profilePicture: imageUrl }, { new: true }).select('-password');
    return {
        message: "Profile picture updated successfully via Cloudinary",
        data: updatedUser,
        meta: { statusCode: 200 }
    };
})));
userController.post('/upload-cover', auth_middleware_1.authenticate, upload_middleware_1.uploadCover.single('coverPicture'), (0, Middlewares_1.responseFormatter)((req) => __awaiter(void 0, void 0, void 0, function* () {
    var _a;
    if (!req.file)
        throw new exceptions_1.BadRequestException("No cover image provided");
    const user = yield user_model_1.default.findById(req.user._id).select("-password");
    if (!user)
        throw new exceptions_1.NotFoundException("User not found");
    const uploadedCoverUrl = req.file.path;
    const existingCovers = ((_a = user.coverPictures) !== null && _a !== void 0 ? _a : []);
    user.coverPictures = [uploadedCoverUrl, ...existingCovers.filter((cover) => cover !== uploadedCoverUrl)].slice(0, 8);
    yield user.save();
    return { message: "Cover photo added", data: user, meta: { statusCode: 200 } };
})));
userController.delete('/cover', auth_middleware_1.authenticate, (0, Middlewares_1.responseFormatter)((req) => __awaiter(void 0, void 0, void 0, function* () {
    var _a;
    var _b;
    const coverPicture = (_a = req.body) === null || _a === void 0 ? void 0 : _a.coverPicture;
    if (typeof coverPicture !== "string")
        throw new exceptions_1.BadRequestException("coverPicture is required");
    const user = yield user_model_1.default.findById(req.user._id).select("-password");
    if (!user)
        throw new exceptions_1.NotFoundException("User not found");
    const existingCovers = ((_b = user.coverPictures) !== null && _b !== void 0 ? _b : []);
    if (!existingCovers.includes(coverPicture))
        throw new exceptions_1.NotFoundException("Cover photo not found");
    user.coverPictures = existingCovers.filter((cover) => cover !== coverPicture);
    yield user.save();
    return { message: "Cover photo removed", data: user, meta: { statusCode: 200 } };
})));
// PUT: Update logged-in user's profile
userController.put('/profile', auth_middleware_1.authenticate, (0, validation_middleware_1.default)(user_validators_1.UpdateUserSchema), (0, Middlewares_1.responseFormatter)((req, res, _next) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b;
    var _c, _d;
    const result = yield user_service_1.default.updateUserProfile(req.user._id.toString(), req.body);
    if (((_a = req.body) === null || _a === void 0 ? void 0 : _a.customStatusText) !== undefined || ((_b = req.body) === null || _b === void 0 ? void 0 : _b.customStatusEmoji) !== undefined) {
        const userId = req.user._id.toString();
        const customStatus = {
            customStatusText: (_c = result.customStatusText) !== null && _c !== void 0 ? _c : "",
            customStatusEmoji: (_d = result.customStatusEmoji) !== null && _d !== void 0 ? _d : "",
        };
        (0, socket_service_1.publishUserEvent)(userId, "presence:update", Object.assign({ userId }, customStatus));
        void (0, socket_service_1.publishEventToFriends)(userId, "presence:update", customStatus)
            .catch((error) => console.error("Could not broadcast custom status:", error));
    }
    return {
        message: "User profile updated successfully",
        data: result,
        meta: { statusCode: 200 }
    };
})));
exports.default = userController;
