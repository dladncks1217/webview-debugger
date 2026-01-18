import { WebSocketServer, WebSocket } from "ws";
import { IncomingMessage } from "http";
import { sessions } from "../session";

export function setupWebSocketHandler(wss: WebSocketServer) {
  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    const url = new URL(req.url || "", `http://${req.headers.host}`);
    const pathParts = url.pathname.split("/");

    if (pathParts[2] === "webview") {
      handleWebViewConnection(ws, pathParts[3]);
    } else if (pathParts[2] === "devtools") {
      handleDevToolsConnection(ws, pathParts[3]);
    }
  });
}

function handleWebViewConnection(ws: WebSocket, sessionId: string) {
  const session = sessions.get(sessionId);

  if (!session) {
    ws.close(1008, "Session not found");
    return;
  }

  session.webviewWs = ws;
  console.log(`WebView connected: ${sessionId}`);

  ws.on("message", (data) => {
    // WebView에서 온 CDP 메시지를 DevTools로 릴레이
    if (
      session.devtoolsWs &&
      session.devtoolsWs.readyState === WebSocket.OPEN
    ) {
      session.devtoolsWs.send(
        JSON.stringify({
          type: "cdp-message",
          data: JSON.parse(data.toString()),
        })
      );
    }
  });

  ws.on("close", () => {
    console.log(`WebView disconnected: ${sessionId}`);
    session.webviewWs = null;
  });

  ws.on("error", (error) => {
    console.error(`WebView error: ${sessionId}`, error);
  });
}

function handleDevToolsConnection(ws: WebSocket, sessionId: string) {
  const session = sessions.get(sessionId);

  if (!session) {
    ws.close(1008, "Session not found");
    return;
  }

  session.devtoolsWs = ws;
  console.log(`DevTools connected: ${sessionId}`);

  ws.on("message", (data) => {
    console.log("DevTools message:", data.toString());
    // DevTools에서 온 CDP 메시지를 WebView로 릴레이
    if (session.webviewWs && session.webviewWs.readyState === WebSocket.OPEN) {
      try {
        const message = JSON.parse(data.toString());
        if (message.type === "cdp-message") {
          session.webviewWs.send(JSON.stringify(message.data));
        }
      } catch (e) {
        console.error("Error relaying message to webview:", e);
      }
    }
  });

  ws.on("close", () => {
    console.log(`DevTools disconnected: ${sessionId}`);
    session.devtoolsWs = null;
  });

  ws.on("error", (error) => {
    console.error(`DevTools error: ${sessionId}`, error);
  });
}
