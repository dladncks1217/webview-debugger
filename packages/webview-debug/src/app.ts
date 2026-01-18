import express from "express";
import { WebSocketServer } from "ws";
import { createServer } from "http";
import cors from "cors";
import { join } from "path";
import morgan from "morgan";
import router from "./routes";
import { setupWebSocketHandler } from "./websocket/handler";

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

server.listen(PORT, () => {
  console.log(
    `🚀 WebView Debugging Server running on http://localhost:${PORT}`
  );
  console.log(
    `📝 Create a session: POST http://localhost:${PORT}/api/sessions`
  );
  console.log(`📦 Client library: http://localhost:${PORT}/client.js`);
});
