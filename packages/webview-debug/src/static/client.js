// 클라이언트 사이드 라이브러리
(function () {
  const SERVER_URL = window.WEBVIEW_DEBUG_SERVER_URL || "http://localhost:3001";
  let currentSessionId = null;
  let debugButton = null;
  let webviewWs = null;
  let messageId = 1;
  let networkRequestId = 1;
  const networkResponseBodies = new Map();
  const messageQueue = [];
  let networkMonitoringStarted = false;

  function connectWebView(webviewUrl) {
    webviewWs = new WebSocket(webviewUrl);

    webviewWs.onopen = () => {
      console.log("WebView WebSocket connected");

      sendCDPMessage({
        method: "Runtime.enable",
        id: messageId++,
      });

      sendCDPMessage({
        method: "Network.enable",
        id: messageId++,
      });

      interceptConsole();

      // 큐에 쌓인 메시지들 전송
      flushMessageQueue();
    };

    webviewWs.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        handleCDPMessage(message);
      } catch (e) {
        console.error("Error handling CDP message:", e);
      }
    };

    webviewWs.onerror = (error) => {
      console.error("WebView WebSocket error:", error);
    };

    webviewWs.onclose = () => {
      console.log("WebView WebSocket closed");
      webviewWs = null;
    };
  }

  function sendCDPMessage(message) {
    if (webviewWs && webviewWs.readyState === WebSocket.OPEN) {
      webviewWs.send(JSON.stringify(message));
    } else {
      // WebSocket이 연결되지 않았으면 큐에 저장
      messageQueue.push(message);
    }
  }

  function flushMessageQueue() {
    while (
      messageQueue.length > 0 &&
      webviewWs &&
      webviewWs.readyState === WebSocket.OPEN
    ) {
      const message = messageQueue.shift();
      webviewWs.send(JSON.stringify(message));
    }
  }

  function handleCDPMessage(message) {
    if (message.id && message.method) {
      handleCDPCommand(message);
    } else if (message.id && message.error) {
      console.error("CDP error:", message.error);
    }
  }

  function handleCDPCommand(message) {
    const { method, id, params } = message;

    switch (method) {
      case "Network.getResponseBody":
        if (params && params.requestId) {
          const responseBody = networkResponseBodies.get(params.requestId);
          if (responseBody) {
            sendCDPMessage({
              id: id,
              result: {
                body: responseBody.body,
                base64Encoded: responseBody.base64Encoded,
              },
            });
          } else {
            sendCDPMessage({
              id: id,
              error: {
                code: -32602,
                message: "Response body not found",
              },
            });
          }
        }
        break;

      default:
        sendCDPMessage({
          id: id,
          result: {},
        });
    }
  }

  function startNetworkMonitoring() {
    // 이미 시작되었으면 중복 호출 방지
    if (networkMonitoringStarted) {
      return;
    }
    networkMonitoringStarted = true;

    const originalFetch = window.fetch;
    window.fetch = async function (input, init) {
      const requestId = networkRequestId++;
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.href
          : input.url;
      const method = init?.method || "GET";

      sendCDPMessage({
        method: "Network.requestWillBeSent",
        params: {
          requestId: String(requestId),
          loaderId: String(requestId),
          documentURL: window.location.href,
          request: {
            url: url,
            method: method,
            headers: init?.headers
              ? typeof init.headers === "object" &&
                !(init.headers instanceof Headers)
                ? init.headers
                : {}
              : {},
            postData: init?.body ? String(init.body) : undefined,
          },
          timestamp: Date.now() / 1000,
          initiator: {
            type: "script",
          },
        },
      });

      try {
        const response = await originalFetch.call(this, input, init);
        const clonedResponse = response.clone();

        const headers = {};
        response.headers.forEach((value, key) => {
          headers[key] = value;
        });

        sendCDPMessage({
          method: "Network.responseReceived",
          params: {
            requestId: String(requestId),
            loaderId: String(requestId),
            timestamp: Date.now() / 1000,
            type: "Document",
            response: {
              url: url,
              status: response.status,
              statusText: response.statusText,
              headers: headers,
              mimeType: response.headers.get("content-type") || "text/html",
              connectionReused: false,
              connectionId: requestId,
              fromDiskCache: false,
              fromServiceWorker: false,
              encodedDataLength: 0,
            },
          },
        });

        const contentType = response.headers.get("content-type") || "";
        const isBinary =
          !contentType.startsWith("text/") &&
          !contentType.includes("json") &&
          !contentType.includes("xml") &&
          !contentType.includes("javascript");

        let responseBody;
        let base64Encoded = false;

        if (isBinary) {
          const arrayBuffer = await clonedResponse.arrayBuffer();
          const base64 = btoa(
            String.fromCharCode(...new Uint8Array(arrayBuffer))
          );
          responseBody = base64;
          base64Encoded = true;
        } else {
          responseBody = await clonedResponse.text();
        }

        // 응답 본문 저장
        networkResponseBodies.set(String(requestId), {
          body: responseBody,
          base64Encoded: base64Encoded,
        });

        // Network.dataReceived 이벤트 전송
        const chunkSize = 1024 * 64;
        for (let i = 0; i < responseBody.length; i += chunkSize) {
          const chunk = responseBody.slice(i, i + chunkSize);
          sendCDPMessage({
            method: "Network.dataReceived",
            params: {
              requestId: String(requestId),
              timestamp: Date.now() / 1000,
              dataLength: chunk.length,
              encodedDataLength: chunk.length,
            },
          });
        }

        sendCDPMessage({
          method: "Network.loadingFinished",
          params: {
            requestId: String(requestId),
            timestamp: Date.now() / 1000,
            encodedDataLength: responseBody.length,
          },
        });

        return response;
      } catch (error) {
        sendCDPMessage({
          method: "Network.loadingFailed",
          params: {
            requestId: String(requestId),
            timestamp: Date.now() / 1000,
            errorText: error instanceof Error ? error.message : String(error),
            canceled: false,
          },
        });
        throw error;
      }
    };

    const originalXHROpen = XMLHttpRequest.prototype.open;
    const originalXHRSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (
      method,
      url,
      async,
      username,
      password
    ) {
      this._debugMethod = method;
      this._debugUrl = typeof url === "string" ? url : url.href;
      this._debugRequestId = networkRequestId++;
      return originalXHROpen.call(
        this,
        method,
        url,
        async ?? true,
        username,
        password
      );
    };

    XMLHttpRequest.prototype.send = function (body) {
      const requestId = this._debugRequestId;
      const method = this._debugMethod;
      const url = this._debugUrl;

      if (requestId) {
        sendCDPMessage({
          method: "Network.requestWillBeSent",
          params: {
            requestId: String(requestId),
            loaderId: String(requestId),
            documentURL: window.location.href,
            request: {
              url: url,
              method: method,
              headers: {},
              postData: body ? String(body) : undefined,
            },
            timestamp: Date.now() / 1000,
            initiator: {
              type: "script",
            },
          },
        });

        this.addEventListener("load", function () {
          const responseText = this.responseText || "";
          const contentType = this.getResponseHeader("content-type") || "";
          const isBinary =
            !contentType.startsWith("text/") &&
            !contentType.includes("json") &&
            !contentType.includes("xml") &&
            !contentType.includes("javascript");

          let responseBody;
          let base64Encoded = false;

          if (isBinary && this.response) {
            try {
              const arrayBuffer = this.response;
              const base64 = btoa(
                String.fromCharCode(...new Uint8Array(arrayBuffer))
              );
              responseBody = base64;
              base64Encoded = true;
            } catch {
              responseBody = responseText;
            }
          } else {
            responseBody = responseText;
          }

          // 응답 본문 저장
          networkResponseBodies.set(String(requestId), {
            body: responseBody,
            base64Encoded: base64Encoded,
          });

          sendCDPMessage({
            method: "Network.responseReceived",
            params: {
              requestId: String(requestId),
              loaderId: String(requestId),
              timestamp: Date.now() / 1000,
              type: "XHR",
              response: {
                url: url,
                status: this.status,
                statusText: this.statusText,
                headers: {},
                mimeType: contentType || "application/json",
                connectionReused: false,
                connectionId: requestId,
                fromDiskCache: false,
                fromServiceWorker: false,
                encodedDataLength: responseBody.length,
              },
            },
          });

          // Network.dataReceived 이벤트 전송
          const chunkSize = 1024 * 64;
          for (let i = 0; i < responseBody.length; i += chunkSize) {
            const chunk = responseBody.slice(i, i + chunkSize);
            sendCDPMessage({
              method: "Network.dataReceived",
              params: {
                requestId: String(requestId),
                timestamp: Date.now() / 1000,
                dataLength: chunk.length,
                encodedDataLength: chunk.length,
              },
            });
          }

          sendCDPMessage({
            method: "Network.loadingFinished",
            params: {
              requestId: String(requestId),
              timestamp: Date.now() / 1000,
              encodedDataLength: responseBody.length,
            },
          });

          // 응답 본문도 함께 전송
          sendCDPMessage({
            method: "Network.responseBodyAvailable",
            params: {
              requestId: String(requestId),
              body: responseBody,
              base64Encoded: base64Encoded,
            },
          });
        });

        this.addEventListener("error", function () {
          sendCDPMessage({
            method: "Network.loadingFailed",
            params: {
              requestId: String(requestId),
              timestamp: Date.now() / 1000,
              errorText: "Network error",
              canceled: false,
            },
          });
        });
      }

      return originalXHRSend.call(this, body);
    };
  }

  function interceptConsole() {
    const originalLog = console.log;
    const originalError = console.error;
    const originalWarn = console.warn;
    const originalInfo = console.info;
    const originalDebug = console.debug;

    console.log = function (...args) {
      originalLog.apply(console, args);
      sendConsoleMessage("log", args);
    };

    console.error = function (...args) {
      originalError.apply(console, args);
      sendConsoleMessage("error", args);
    };

    console.warn = function (...args) {
      originalWarn.apply(console, args);
      sendConsoleMessage("warn", args);
    };

    console.info = function (...args) {
      originalInfo.apply(console, args);
      sendConsoleMessage("info", args);
    };

    console.debug = function (...args) {
      originalDebug.apply(console, args);
      sendConsoleMessage("debug", args);
    };
  }

  function sendConsoleMessage(type, args) {
    if (!webviewWs || webviewWs.readyState !== WebSocket.OPEN) {
      return;
    }

    const cdpMessage = {
      method: "Runtime.consoleAPICalled",
      params: {
        type: type,
        args: args.map((arg) => {
          if (typeof arg === "string") {
            return { type: "string", value: arg };
          } else if (typeof arg === "number") {
            return { type: "number", value: arg };
          } else if (typeof arg === "object") {
            return { type: "object", value: JSON.stringify(arg) };
          }
          return { type: "string", value: String(arg) };
        }),
        executionContextId: 1,
        timestamp: Date.now(),
      },
    };

    sendCDPMessage(cdpMessage);
  }

  window.initWebViewDebug = async function (options = {}) {
    const {
      serverUrl = SERVER_URL,
      position = "bottom-right",
      size = 48,
      color = "#ff6b6b",
    } = options;

    if (debugButton) {
      debugButton.remove();
    }

    if (webviewWs) {
      webviewWs.close();
      webviewWs = null;
    }

    try {
      const response = await fetch(serverUrl + "/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      if (!response.ok) {
        throw new Error("세션 생성에 실패했습니다");
      }

      const data = await response.json();
      currentSessionId = data.sessionId;

      // 네트워크 모니터링을 먼저 시작 (WebSocket 연결 전)
      startNetworkMonitoring();

      debugButton = document.createElement("button");
      debugButton.innerHTML = "+";
      debugButton.style.cssText = `
        position: fixed;
        ${position.includes("right") ? "right" : "left"}: 20px;
        ${position.includes("bottom") ? "bottom" : "top"}: 20px;
        width: ${size}px;
        height: ${size}px;
        background-color: ${color};
        color: white;
        border: none;
        border-radius: 4px;
        font-size: ${size * 0.6}px;
        font-weight: bold;
        cursor: pointer;
        z-index: 999999;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 0.2s, box-shadow 0.2s;
        user-select: none;
      `;

      debugButton.addEventListener("click", async () => {
        const sessionIdToCopy = currentSessionId || data.sessionId;
        const debugUrl = `http://localhost:3001/devtools/${sessionIdToCopy}`;

        navigator.clipboard.writeText(debugUrl);
      });

      document.body.appendChild(debugButton);

      connectWebView(data.webviewUrl);
    } catch (error) {
      console.error("WebView Debug 초기화 실패:", error);
    }
  };

  window.removeDebugButton = function () {
    if (debugButton) {
      debugButton.remove();
      debugButton = null;
    }
    if (webviewWs) {
      webviewWs.close();
      webviewWs = null;
    }
    currentSessionId = null;
  };

  window.getCurrentSessionId = function () {
    return currentSessionId;
  };

  // 자동 초기화 함수
  async function autoInitialize() {
    // 이미 초기화되었으면 중복 실행 방지
    if (debugButton || webviewWs) {
      return;
    }

    try {
      const response = await fetch(SERVER_URL + "/api/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });

      if (!response.ok) {
        throw new Error("세션 생성에 실패했습니다");
      }

      const data = await response.json();
      currentSessionId = data.sessionId;

      // 네트워크 모니터링을 먼저 시작 (WebSocket 연결 전)
      startNetworkMonitoring();

      // 버튼 생성
      debugButton = document.createElement("button");
      debugButton.innerHTML = "+";
      debugButton.style.cssText = `
        position: fixed;
        right: 20px;
        bottom: 20px;
        width: 48px;
        height: 48px;
        background-color: #ff6b6b;
        color: white;
        border: none;
        border-radius: 4px;
        font-size: 28px;
        font-weight: bold;
        cursor: pointer;
        z-index: 999999;
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        display: flex;
        align-items: center;
        justify-content: center;
        transition: transform 0.2s, box-shadow 0.2s;
        user-select: none;
      `;

      debugButton.addEventListener("click", async () => {
        const sessionIdToCopy = currentSessionId || data.sessionId;
        const debugUrl = `http://localhost:3001/devtools/${sessionIdToCopy}`;

        navigator.clipboard.writeText(debugUrl);
      });

      document.body.appendChild(debugButton);

      // WebSocket 연결
      connectWebView(data.webviewUrl);
    } catch (error) {
      console.error("WebView Debug 자동 초기화 실패:", error);
    }
  }

  // 스크립트 로드 시 자동 초기화
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", autoInitialize);
  } else {
    // DOM이 이미 로드된 경우 즉시 초기화
    autoInitialize();
  }
})();
