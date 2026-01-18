import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import cors from "cors";
import { join } from "path";
import morgan from "morgan";
import router from "./routes";
import { setupWebSocketHandler } from "./websocket/handler";
import { redis } from "./redis";

const staticPath = join(
  __dirname,
  __dirname.includes("dist") ? "static" : "../src/static"
);

const app = express();
app.use(cors());
app.use(express.json());
app.use(morgan("dev"));

app.use("/static", express.static(staticPath));
app.use("/", router);

const server = createServer(app);
const wss = new WebSocketServer({ server });

setupWebSocketHandler(wss);

const PORT = process.env.PORT || 3001;

// Redis 연결 확인 후 서버 시작
async function startServer() {
  try {
    await redis.ping();
    console.log("✅ Redis connection verified");
  } catch (error) {
    console.warn("⚠️  Redis connection failed, retrying...");

    let retries = 0;
    const maxRetries = 10;
    while (retries < maxRetries) {
      try {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await redis.ping();
        console.log("redis 연결됨");
        break;
      } catch (err) {
        retries++;
        if (retries >= maxRetries) {
          console.error("redis 연결실패", maxRetries, "attempts");
        } else {
          console.log(`재연결중... (${retries}/${maxRetries})`);
        }
      }
    }
  }

  server.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
