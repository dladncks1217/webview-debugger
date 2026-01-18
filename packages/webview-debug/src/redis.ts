import Redis from "ioredis";

// TTL 설정 (초 단위, 환경 변수로 설정 가능)
export const TTL = {
  // 기본 30분
  NETWORK_REQUEST: parseInt(process.env.REDIS_TTL_NETWORK || "1800"),
  NETWORK_LIST: parseInt(process.env.REDIS_TTL_NETWORK_LIST || "1800"),
  NETWORK_CHUNKS: parseInt(process.env.REDIS_TTL_NETWORK_CHUNKS || "1800"),
  CONSOLE_LOG: parseInt(process.env.REDIS_TTL_CONSOLE || "1800"),
};

// Redis 클라이언트 생성
export const redis = new Redis({
  host: process.env.REDIS_HOST || "localhost",
  port: parseInt(process.env.REDIS_PORT || "6379"),
  retryStrategy: (times: number) => {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
});

redis.on("connect", () => {
  console.log("Redis 연결됨");
});

redis.on("error", (err: Error) => {
  console.error("Redis error:", err);
});

// 세션 데이터 저장 키 생성 헬퍼
export const getSessionKey = (sessionId: string, type: string) => {
  return `session:${sessionId}:${type}`;
};

// 네트워크 요청 저장
export async function saveNetworkRequest(
  sessionId: string,
  requestId: string,
  eventType: string,
  data: any
) {
  const key = getSessionKey(sessionId, `network:${requestId}`);

  if (eventType === "requestWillBeSent") {
    await redis.hset(key, "request", JSON.stringify(data));
    await redis.hset(key, "requestId", requestId);
    await redis.hset(key, "timestamp", Date.now().toString());

    // 네트워크 요청 키 TTL
    await redis.expire(key, TTL.NETWORK_REQUEST);
  } else if (eventType === "responseReceived") {
    await redis.hset(key, "response", JSON.stringify(data));

    await redis.expire(key, TTL.NETWORK_REQUEST);
  } else if (eventType === "dataReceived") {
    // 데이터 청크 리스트로 저장
    const chunksKey = `${key}:chunks`;
    await redis.lpush(chunksKey, JSON.stringify(data));
    // 청크 리스트 TTL 설정
    await redis.expire(chunksKey, TTL.NETWORK_CHUNKS);
  } else if (eventType === "loadingFinished") {
    await redis.hset(key, "finished", JSON.stringify(data));
    // 완료된 요청 세션의 네트워크 리스트에 추가
    const listKey = getSessionKey(sessionId, "network:list");
    await redis.lpush(listKey, requestId);
    // 네트워크 요청 키와 리스트 TTL 설정
    await redis.expire(key, TTL.NETWORK_REQUEST);
    await redis.expire(listKey, TTL.NETWORK_LIST);
  } else if (eventType === "loadingFailed") {
    await redis.hset(key, "failed", JSON.stringify(data));
    const listKey = getSessionKey(sessionId, "network:list");
    await redis.lpush(listKey, requestId);
    // 네트워크 요청 키 및 리스트 TTL 설정
    await redis.expire(key, TTL.NETWORK_REQUEST);
    await redis.expire(listKey, TTL.NETWORK_LIST);
  } else if (eventType === "responseBodyAvailable") {
    // 저장해둠
    await redis.hset(
      key,
      "responseBody",
      JSON.stringify({ body: data.body, base64Encoded: data.base64Encoded })
    );
    // TTL 갱신
    await redis.expire(key, TTL.NETWORK_REQUEST);
  }
}

// 콘솔 날아온것들 저장
export async function saveConsoleLog(sessionId: string, data: any) {
  const key = getSessionKey(sessionId, "console");
  await redis.lpush(key, JSON.stringify(data));

  await redis.expire(key, TTL.CONSOLE_LOG);
}

// 세션의 모든 네트워크 요청들 가져오기
export async function getNetworkRequests(sessionId: string) {
  const listKey = getSessionKey(sessionId, "network:list");
  const requestIds = await redis.lrange(listKey, 0, -1);

  const requests = [];
  for (const requestId of requestIds) {
    const key = getSessionKey(sessionId, `network:${requestId}`);
    const request = await redis.hgetall(key);

    if (Object.keys(request).length > 0) {
      const chunks = await redis.lrange(`${key}:chunks`, 0, -1);
      const responseBody = request.responseBody
        ? JSON.parse(request.responseBody)
        : null;

      requests.push({
        requestId,
        request: request.request ? JSON.parse(request.request) : null,
        response: request.response ? JSON.parse(request.response) : null,
        finished: request.finished ? JSON.parse(request.finished) : null,
        failed: request.failed ? JSON.parse(request.failed) : null,
        chunks: chunks.map((chunk: string) => JSON.parse(chunk)),
        responseBody: responseBody,
        timestamp: request.timestamp ? parseInt(request.timestamp) : null,
      });
    }
  }

  // 최신순 정렬
  return requests.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

// 세션의 모든 콘솔 로그 가져오기
export async function getConsoleLogs(sessionId: string, limit: number = 1000) {
  const key = getSessionKey(sessionId, "console");
  const logs = await redis.lrange(key, 0, limit - 1);
  return logs.map((log: string) => JSON.parse(log)).reverse(); // 최신순
}

// 세션 데이터 삭제
export async function deleteSessionData(sessionId: string) {
  const keys = await redis.keys(`session:${sessionId}:*`);
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}
