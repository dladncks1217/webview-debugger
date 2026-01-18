import { WebSocket } from "ws";

export interface DebugSession {
  id: string;
  webviewWs: WebSocket | null;
  devtoolsWs: WebSocket | null;
  createdAt: Date;
}

export const sessions = new Map<string, DebugSession>();
