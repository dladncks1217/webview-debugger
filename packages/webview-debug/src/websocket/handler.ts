import { WebSocketServer, WebSocket } from "ws";
import { IncomingMessage } from "http";
import { sessions } from "../session";
import {
  saveNetworkRequest,
  saveConsoleLog,
  getNetworkRequests,
  getConsoleLogs,
  redis,
} from "../redis";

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

  ws.on("message", async (data) => {
    try {
      const message = JSON.parse(data.toString());

      // CDP 메시지를 Redis에 저장
      if (message.method) {
        if (message.method === "Network.requestWillBeSent") {
          await saveNetworkRequest(
            sessionId,
            message.params.requestId,
            "requestWillBeSent",
            message.params
          );
        } else if (message.method === "Network.responseReceived") {
          await saveNetworkRequest(
            sessionId,
            message.params.requestId,
            "responseReceived",
            message.params
          );
        } else if (message.method === "Network.dataReceived") {
          await saveNetworkRequest(
            sessionId,
            message.params.requestId,
            "dataReceived",
            message.params
          );
        } else if (message.method === "Network.loadingFinished") {
          await saveNetworkRequest(
            sessionId,
            message.params.requestId,
            "loadingFinished",
            message.params
          );
        } else if (message.method === "Network.loadingFailed") {
          await saveNetworkRequest(
            sessionId,
            message.params.requestId,
            "loadingFailed",
            message.params
          );
        } else if (message.method === "Runtime.consoleAPICalled") {
          await saveConsoleLog(sessionId, message.params);
        } else if (message.method === "Network.responseBodyAvailable") {
          await saveNetworkRequest(
            sessionId,
            message.params.requestId,
            "responseBodyAvailable",
            message.params
          );
        }
      }

      // WebView에서 온 CDP 메시지를 DevTools로 릴레이
      if (
        session.devtoolsWs &&
        session.devtoolsWs.readyState === WebSocket.OPEN
      ) {
        session.devtoolsWs.send(
          JSON.stringify({
            type: "cdp-message",
            data: message,
          })
        );
      }
    } catch (error) {
      console.error("Error processing WebView message:", error);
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

async function handleDevToolsConnection(ws: WebSocket, sessionId: string) {
  let session = sessions.get(sessionId);

  // 세션이 없어도 Redis에 데이터가 있으면 세션 생성
  if (!session) {
    const hasData = await redis.exists(`session:${sessionId}:network:list`);
    if (!hasData) {
      // 콘솔 로그도 확인
      const consoleExists = await redis.exists(`session:${sessionId}:console`);
      if (!consoleExists) {
        ws.close(1008, "Session not found");
        return;
      }
    }
    // 세션 생성 (WebView는 연결되지 않았지만 DevTools는 접근 가능)
    session = {
      id: sessionId,
      webviewWs: null,
      devtoolsWs: null,
      createdAt: new Date(),
    };
    sessions.set(sessionId, session);
  }

  session.devtoolsWs = ws;
  console.log(`DevTools connected: ${sessionId}`);

  // Redis에서 이전 데이터 로드 및 전송
  try {
    // 이전 네트워크 요청들 전송
    const networkRequests = await getNetworkRequests(sessionId);
    for (const req of networkRequests) {
      if (req.request) {
        ws.send(
          JSON.stringify({
            type: "cdp-message",
            data: {
              method: "Network.requestWillBeSent",
              params: req.request,
            },
          })
        );
      }
      if (req.response) {
        ws.send(
          JSON.stringify({
            type: "cdp-message",
            data: {
              method: "Network.responseReceived",
              params: req.response,
            },
          })
        );
      }
      // 데이터 청크들 전송
      for (const chunk of req.chunks) {
        ws.send(
          JSON.stringify({
            type: "cdp-message",
            data: {
              method: "Network.dataReceived",
              params: chunk,
            },
          })
        );
      }
      if (req.finished) {
        ws.send(
          JSON.stringify({
            type: "cdp-message",
            data: {
              method: "Network.loadingFinished",
              params: req.finished,
            },
          })
        );
      } else if (req.failed) {
        ws.send(
          JSON.stringify({
            type: "cdp-message",
            data: {
              method: "Network.loadingFailed",
              params: req.failed,
            },
          })
        );
      }
    }

    // 이전 콘솔 로그들 전송
    const consoleLogs = await getConsoleLogs(sessionId);
    for (const log of consoleLogs) {
      ws.send(
        JSON.stringify({
          type: "cdp-message",
          data: {
            method: "Runtime.consoleAPICalled",
            params: log,
          },
        })
      );
    }
  } catch (error) {
    console.error("Error loading historical data from Redis:", error);
  }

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
