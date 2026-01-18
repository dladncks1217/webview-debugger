import { Router, type IRouter } from "express";
import { v4 as uuidv4 } from "uuid";
import handlebars from "handlebars";
import { readFileSync } from "fs";
import { join } from "path";
import { sessions } from "../session";
import { redis } from "../redis";

const router: IRouter = Router();

const staticPath = join(
  __dirname,
  __dirname.includes("dist") ? "static" : "../static"
);

// Handlebars 템플릿 로드
const templatePath = join(
  __dirname,
  __dirname.includes("dist") ? "templates" : "../templates",
  "devtools.hbs"
);
const templateSource = readFileSync(templatePath, "utf-8");
const template = handlebars.compile(templateSource);

// 세션 생성 API
router.post("/api/sessions", (req, res) => {
  const sessionId = uuidv4();
  const session = {
    id: sessionId,
    webviewWs: null,
    devtoolsWs: null,
    createdAt: new Date(),
  };

  sessions.set(sessionId, session);

  res.json({
    sessionId,
    webviewUrl: `ws://localhost:${
      process.env.PORT || 3001
    }/ws/webview/${sessionId}`,
    devtoolsUrl: `http://localhost:${
      process.env.PORT || 3001
    }/devtools/${sessionId}`,
  });
});

// Chrome DevTools Protocol JSON API (Chrome DevTools가 인식)
router.get("/json", (req, res) => {
  const port = process.env.PORT || 3001;
  const targets: any[] = [];

  sessions.forEach((session) => {
    if (session.webviewWs && session.webviewWs.readyState === 1) {
      targets.push({
        description: "",
        devtoolsFrontendUrl: `/devtools/inspector.html?ws=localhost:${port}/ws/devtools/${session.id}`,
        id: session.id,
        title: `WebView Session ${session.id.substring(0, 8)}`,
        type: "page",
        url: `http://localhost:${port}/devtools/${session.id}`,
        webSocketDebuggerUrl: `ws://localhost:${port}/ws/devtools/${session.id}`,
      });
    }
  });

  res.json(targets);
});

router.get("/json/version", (req, res) => {
  res.json({
    Browser: "WebView Debug Server",
    "Protocol-Version": "1.3",
    "User-Agent": "WebView-Debug/1.0",
    "WebKit-Version": "1.0",
  });
});

// DevTools 페이지 제공 - 커스텀 UI (별도 origin에서 직접 접근)
router.get("/devtools/:sessionId", async (req, res) => {
  const { sessionId } = req.params;
  const session = sessions.get(sessionId);

  // 세션이 없어도 Redis에 데이터가 있으면 접근 허용
  if (!session) {
    const hasNetworkData = await redis.exists(
      `session:${sessionId}:network:list`
    );
    const hasConsoleData = await redis.exists(`session:${sessionId}:console`);
    if (!hasNetworkData && !hasConsoleData) {
      return res.status(404).send("Session not found");
    }
  }

  const port = process.env.PORT || 3001;
  const html = template({
    sessionId,
    sessionIdShort: sessionId.substring(0, 8),
    port,
  });

  res.send(html);
});

// 세션 상태 확인 API
router.get("/api/sessions/:sessionId/status", (req, res) => {
  const { sessionId } = req.params;
  const session = sessions.get(sessionId);

  if (!session) {
    return res.status(404).json({ error: "Session not found" });
  }

  res.json({
    sessionId,
    webviewConnected:
      session.webviewWs !== null && session.webviewWs.readyState === 1,
    devtoolsConnected:
      session.devtoolsWs !== null && session.devtoolsWs.readyState === 1,
  });
});

// 정적 파일 제공 (클라이언트 라이브러리)
router.get("/client.js", (req, res) => {
  const port = process.env.PORT || 3001;
  res.type("application/javascript");
  // SERVER_URL을 전역 변수로 설정하는 스크립트 + 정적 파일
  const clientJsPath = join(staticPath, "client.js");
  const clientJs = readFileSync(clientJsPath, "utf-8");
  res.send(`
    window.WEBVIEW_DEBUG_SERVER_URL = 'http://localhost:${port}';
    ${clientJs}
  `);
});

export default router;
