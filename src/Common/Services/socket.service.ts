import type { Server } from "socket.io";
import UserModel from "../../DB/Models/user.model";

let socketServer: Server | undefined;

export const setSocketServer = (server: Server) => {
  socketServer = server;
};

export const publishUserEvent = (userId: string, event: string, payload: unknown) => {
  socketServer?.to(`user:${userId}`).emit(event, payload);
};

export const publishEventToFriends = async (userId: string, event: string, payload: Record<string, unknown>) => {
  if (!socketServer) return;
  const user = await UserModel.findById(userId).select("friends").lean() as unknown as { friends?: Array<{ toString(): string }> } | null;
  for (const friendId of user?.friends ?? []) {
    socketServer.to(`user:${friendId.toString()}`).emit(event, { userId, ...payload });
  }
};
