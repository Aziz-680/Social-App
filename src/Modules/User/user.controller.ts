import { Router, Request, Response, NextFunction } from "express";
import userService from "./user.service";
import { responseFormatter } from "../../Middlewares";
import { authenticate, ISecureRequest } from "../../Middlewares/auth.middleware"; 
import { uploadProfile, uploadCover } from "../../Middlewares/upload.middleware";
import validation from "../../Middlewares/validation.middleware";
import { SearchUsersSchema, UpdateUserSchema } from "../../Validators/user.validators";
import { BadRequestException, NotFoundException } from "../../Common/Utils/Errors/exceptions";
import { publishEventToFriends, publishUserEvent } from "../../Common/Services/socket.service";

import UserModel from '../../DB/Models/user.model'; 

const userController = Router();

userController.get(
    '/search',
    authenticate,
    validation(SearchUsersSchema),
    responseFormatter(async (req: ISecureRequest, res: Response) => {
        const q = String(req.query.q);
        const page = Number(req.query.page ?? 1);
        const limit = Number(req.query.limit ?? 20);
        const result = await userService.searchUsers(q, req.user._id.toString(), page, limit);
        return {
            message: "Users fetched successfully",
            data: result.users,
            meta: { statusCode: 200, pagination: result.pagination }
        };
    })
);

// GET: Fetch public profile of another user by ID
userController.get(
    '/profile/:userId',
    authenticate,
    responseFormatter(async (req: ISecureRequest, res: Response, _next: NextFunction) => {
        const targetUserId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
        const result = await userService.getPublicProfile(targetUserId);
        return {
            message: "Public profile fetched successfully",
            data: result,
            meta: { statusCode: 200 }
        };
    })
);

// GET: Fetch logged-in user's profile
userController.get(
    '/profile', 
    authenticate, 
    responseFormatter(async (req: ISecureRequest, res: Response, _next: NextFunction) => {
        const result = await userService.getUserProfile(req.user._id.toString());
        return { 
            message: "Profile fetched successfully", 
            data: result, 
            meta: { statusCode: 200 } 
        };
    })
);

userController.get(
    '/:userId',
    authenticate,
    responseFormatter(async (req: Request, res: Response) => {
        const userId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
        const result = await userService.getPublicProfile(userId);
        return {
            message: "User profile fetched successfully",
            data: result,
            meta: { statusCode: 200 }
        };
    })
);

// POST: Upload Avatar
userController.post(
    '/upload-avatar',
    authenticate,
    uploadProfile.single('profilePicture'), 
    responseFormatter(async (req: ISecureRequest, res: Response, _next: NextFunction) => {
        if (!req.file) {
            throw new Error("No image file provided.");
        }

        const imageUrl = req.file.path;

        const updatedUser = await UserModel.findByIdAndUpdate(
            req.user._id, 
            { profilePicture: imageUrl }, 
            { new: true }
        ).select('-password');

        return { 
            message: "Profile picture updated successfully via Cloudinary", 
            data: updatedUser, 
            meta: { statusCode: 200 } 
        };
    })
);

userController.post(
    '/upload-cover',
    authenticate,
    uploadCover.single('coverPicture'),
    responseFormatter(async (req: ISecureRequest) => {
        if (!req.file) throw new BadRequestException("No cover image provided");
        const user = await UserModel.findById(req.user._id).select("-password");
        if (!user) throw new NotFoundException("User not found");
        const uploadedCoverUrl = req.file.path;
        const existingCovers = (user.coverPictures ?? []) as string[];
        user.coverPictures = [uploadedCoverUrl, ...existingCovers.filter((cover: string) => cover !== uploadedCoverUrl)].slice(0, 8);
        await user.save();
        return { message: "Cover photo added", data: user, meta: { statusCode: 200 } };
    })
);

userController.delete(
    '/cover',
    authenticate,
    responseFormatter(async (req: ISecureRequest) => {
        const coverPicture = req.body?.coverPicture;
        if (typeof coverPicture !== "string") throw new BadRequestException("coverPicture is required");
        const user = await UserModel.findById(req.user._id).select("-password");
        if (!user) throw new NotFoundException("User not found");
        const existingCovers = (user.coverPictures ?? []) as string[];
        if (!existingCovers.includes(coverPicture)) throw new NotFoundException("Cover photo not found");
        user.coverPictures = existingCovers.filter((cover: string) => cover !== coverPicture);
        await user.save();
        return { message: "Cover photo removed", data: user, meta: { statusCode: 200 } };
    })
);

// PUT: Update logged-in user's profile
userController.put(
    '/profile', 
    authenticate,
    validation(UpdateUserSchema),
    responseFormatter(async (req: ISecureRequest, res: Response, _next: NextFunction) => {
        const result = await userService.updateUserProfile(req.user._id.toString(), req.body);
        if (req.body?.customStatusText !== undefined || req.body?.customStatusEmoji !== undefined) {
            const userId = req.user._id.toString();
            const customStatus = {
                customStatusText: result.customStatusText ?? "",
                customStatusEmoji: result.customStatusEmoji ?? "",
            };
            publishUserEvent(userId, "presence:update", { userId, ...customStatus });
            void publishEventToFriends(userId, "presence:update", customStatus)
                .catch((error: unknown) => console.error("Could not broadcast custom status:", error));
        }
        return { 
            message: "User profile updated successfully", 
            data: result, 
            meta: { statusCode: 200 } 
        };
    })
);

export default userController;