import type { Server } from "socket.io";

let socketServer: Server | undefined;

export const setSocketServer = (server: Server) => {
  socketServer = server;
};

export const publishUserEvent = (userId: string, event: string, payload: unknown) => {
  socketServer?.to(`user:${userId}`).emit(event, payload);
};
