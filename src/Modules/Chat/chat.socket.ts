import type { Server as HttpServer } from "http";
import { Server, Socket } from "socket.io";
import TokenService from "../../Common/Services/token.service";
import ConversationModel from "../../DB/Models/conversation.model";
import type { IMessage } from "../../DB/Models/message.model";
import chatService from "./chat.service";
import { envConfig } from "../../config";
import { TooManyRequestsException } from "../../Common/Utils/Errors/exceptions";
import UserModel from "../../DB/Models/user.model";
import { setSocketServer } from "../../Common/Services/socket.service";

interface AuthenticatedSocket extends Socket {
  data: { userId?: string; availability?: "active" | "away" };
}

type SocketAck = (result: { success: boolean; message?: string; data?: unknown }) => void;

let chatIO: Server | undefined;
const presenceSockets = new Map<string, Set<string>>();
const availabilityByUser = new Map<string, "active" | "away">();

const conversationRoom = (id: string) => `conversation:${id}`;
const userRoom = (id: string) => `user:${id}`;

const publishPresenceToFriends = async (userId: string) => {
  if (!chatIO) return;
  const user = await UserModel.findById(userId).select("friends").lean() as unknown as { friends?: Array<{ toString(): string }> } | null;
  const status: "active" | "away" | "offline" = (presenceSockets.get(userId)?.size ?? 0) > 0
    ? availabilityByUser.get(userId) ?? "active"
    : "offline";
  for (const friendId of user?.friends ?? []) {
    chatIO.to(userRoom(friendId.toString())).emit("presence:update", { userId, status });
  }
};

const acknowledgeSocketError = (ack: SocketAck | undefined, error: unknown) => {
  const statusCode = Number((error as { statusCode?: number })?.statusCode);
  if (!Number.isInteger(statusCode) || statusCode >= 500) {
    console.error("Chat socket operation failed:", error);
    ack?.({ success: false, message: "Request failed" });
    return;
  }
  ack?.({ success: false, message: (error as Error).message });
};

const readCookieToken = (cookieHeader?: string) => {
  const tokenCookie = cookieHeader?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("token="));
  if (!tokenCookie) return undefined;
  try {
    return decodeURIComponent(tokenCookie.slice("token=".length));
  } catch {
    return undefined;
  }
};

export const initializeChatSocket = (httpServer: HttpServer) => {
  const io = new Server(httpServer, {
    cors: { origin: envConfig.app.corsOrigins, credentials: true },
  });
  chatIO = io;
  setSocketServer(io);

  io.use((socket, next) => {
    void (async () => {
      const authToken = socket.handshake.auth?.token;
      const token = typeof authToken === "string" && authToken.length > 0
        ? authToken
        : readCookieToken(socket.handshake.headers.cookie);
      if (!token) throw new Error("Authentication required");

      const decoded = await TokenService.decodeToken({ token, tokenType: "ACCESS" });
      const authenticatedSocket = socket as AuthenticatedSocket;
      authenticatedSocket.data.userId = decoded.user._id.toString();
      const profile = await UserModel.findById(decoded.user._id).select("status");
      authenticatedSocket.data.availability = profile?.status === "away" ? "away" : "active";
    })()
      .then(() => next())
      .catch(() => next(new Error("Unauthorized")));
  });

  io.on("connection", (rawSocket) => {
    const socket = rawSocket as AuthenticatedSocket;
    const userId = socket.data.userId;
    if (!userId) {
      socket.disconnect(true);
      return;
    }
    void socket.join(userRoom(userId));
    const activeSockets = presenceSockets.get(userId) ?? new Set<string>();
    const wasOnline = activeSockets.size > 0;
    const availability = availabilityByUser.get(userId) ?? socket.data.availability ?? "active";
    activeSockets.add(socket.id);
    presenceSockets.set(userId, activeSockets);
    availabilityByUser.set(userId, availability);
    if (!wasOnline) void publishPresenceToFriends(userId);
    let sendWindowStartedAt = Date.now();
    let sentMessagesInWindow = 0;

    socket.on("chat:join", (payload: { conversationId?: unknown }, ack?: SocketAck) => {
      void (async () => {
        if (typeof payload?.conversationId !== "string") throw new Error("conversationId is required");
        await chatService.assertParticipant(userId, payload.conversationId);
        await socket.join(conversationRoom(payload.conversationId));
        ack?.({ success: true, data: { conversationId: payload.conversationId } });
      })().catch((error: unknown) => acknowledgeSocketError(ack, error));
    });

    socket.on("presence:subscribe", (payload: { userIds?: unknown }) => {
      void (async () => {
        const requestedIds = Array.isArray(payload?.userIds)
          ? [...new Set(payload.userIds.filter((id): id is string => typeof id === "string" && id.length <= 100))]
          : [];
        const viewer = await UserModel.findById(userId).select("friends").lean() as unknown as { friends?: Array<{ toString(): string }> } | null;
        const friendIds = new Set((viewer?.friends ?? []).map((id) => id.toString()));
        const allowedIds = requestedIds.filter((id) => id === userId || friendIds.has(id));
        const statuses: Record<string, "active" | "away" | "offline"> = {};
        for (const id of allowedIds) {
          statuses[id] = (presenceSockets.get(id)?.size ?? 0) > 0
            ? availabilityByUser.get(id) ?? "active"
            : "offline";
        }
        const profiles = await UserModel.find({ _id: { $in: allowedIds } })
          .select("_id customStatusText customStatusEmoji")
          .lean() as unknown as Array<{ _id: { toString(): string }; customStatusText?: string; customStatusEmoji?: string }>;
        const customStatuses: Record<string, { text: string; emoji: string }> = {};
        for (const profile of profiles) {
          customStatuses[profile._id.toString()] = {
            text: profile.customStatusText ?? "",
            emoji: profile.customStatusEmoji ?? "",
          };
        }
        socket.emit("presence:snapshot", { userIds: allowedIds, statuses, customStatuses });
      })().catch((error: unknown) => console.error("Presence subscription failed:", error));
    });

    socket.on("presence:set-availability", (payload: { status?: unknown }, ack?: SocketAck) => {
      void (async () => {
        if (payload?.status !== "active" && payload?.status !== "away") {
          throw new Error("Availability must be active or away");
        }
        const status = payload.status;
        availabilityByUser.set(userId, status);
        await UserModel.updateOne({ _id: userId }, { $set: { status } });
        const update = { userId, status };
        io.to(userRoom(userId)).emit("presence:update", update);
        await publishPresenceToFriends(userId);
        ack?.({ success: true, data: update });
      })().catch((error: unknown) => acknowledgeSocketError(ack, error));
    });

    socket.on("chat:delivered", (payload: { messageId?: unknown }, ack?: SocketAck) => {
      void (async () => {
        if (typeof payload?.messageId !== "string") throw new Error("messageId is required");
        const receipt = await chatService.markMessageDelivered(userId, payload.messageId);
        io.to(userRoom(receipt.senderId)).emit("chat:delivered", receipt);
        ack?.({ success: true, data: receipt });
      })().catch((error: unknown) => acknowledgeSocketError(ack, error));
    });

    socket.on("chat:send", (payload: { conversationId?: unknown; text?: unknown }, ack?: SocketAck) => {
      void (async () => {
        const now = Date.now();
        if (now - sendWindowStartedAt >= 10_000) {
          sendWindowStartedAt = now;
          sentMessagesInWindow = 0;
        }
        if (sentMessagesInWindow >= 20) {
          throw new TooManyRequestsException("Too many messages. Try again shortly.");
        }
        sentMessagesInWindow += 1;
        if (typeof payload?.conversationId !== "string" || typeof payload?.text !== "string") {
          throw new Error("conversationId and text are required");
        }
        const message = await chatService.sendMessage(userId, payload.conversationId, payload.text);
        await socket.join(conversationRoom(payload.conversationId));
        await publishChatMessage(message);
        ack?.({ success: true, data: message });
      })().catch((error: unknown) => acknowledgeSocketError(ack, error));
    });

    socket.on("chat:typing", (payload: { conversationId?: unknown; isTyping?: unknown }, ack?: SocketAck) => {
      void (async () => {
        if (typeof payload?.conversationId !== "string" || typeof payload.isTyping !== "boolean") {
          throw new Error("conversationId and isTyping are required");
        }
        await chatService.assertParticipant(userId, payload.conversationId);
        await socket.join(conversationRoom(payload.conversationId));
        socket.to(conversationRoom(payload.conversationId)).emit("chat:typing", {
          conversationId: payload.conversationId,
          userId,
          isTyping: payload.isTyping,
        });
        ack?.({ success: true });
      })().catch((error: unknown) => acknowledgeSocketError(ack, error));
    });

    socket.on("chat:read", (payload: { conversationId?: unknown }, ack?: SocketAck) => {
      void (async () => {
        if (typeof payload?.conversationId !== "string") throw new Error("conversationId is required");
        const receipt = await chatService.markConversationRead(userId, payload.conversationId);
        await socket.join(conversationRoom(payload.conversationId));
        io.to(conversationRoom(payload.conversationId)).emit("chat:read", receipt);
        ack?.({ success: true, data: receipt });
      })().catch((error: unknown) => acknowledgeSocketError(ack, error));
    });

    socket.on("disconnect", () => {
      const sockets = presenceSockets.get(userId);
      sockets?.delete(socket.id);
      if (sockets?.size === 0) {
        presenceSockets.delete(userId);
        availabilityByUser.delete(userId);
        void publishPresenceToFriends(userId);
      }
    });
  });

  return io;
};

export const publishChatMessage = async (message: IMessage) => {
  if (!chatIO) return;
  const messageData = message.toObject();
  const conversationId = message.conversationId.toString();
  chatIO.to(conversationRoom(conversationId)).emit("chat:message", messageData);

  const conversation = await ConversationModel.findById(conversationId).select("participants");
  const recipientIds = conversation?.participants
    .map((participant: { toString(): string }) => participant.toString())
    .filter((participantId: string) => {
      const sender = message.senderId as unknown as { _id?: { toString(): string }; toString(): string };
      return participantId !== (sender._id?.toString() ?? sender.toString());
    }) ?? [];
  for (const recipientId of recipientIds) {
    chatIO.to(userRoom(recipientId)).emit("chat:inbox:new-message", messageData);
  }
};