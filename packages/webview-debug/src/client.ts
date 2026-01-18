// 클라이언트 사이드 라이브러리
// 웹뷰에 + 버튼 오버레이를 추가하고 DevTools 링크를 제공

interface DebugButtonOptions {
  serverUrl?: string;
  position?: "bottom-right" | "bottom-left" | "top-right" | "top-left";
  size?: number;
  color?: string;
}

let currentSessionId: string | null = null;
let debugButton: HTMLButtonElement | null = null;
let webviewWs: WebSocket | null = null;
let messageId = 1;
let domObserver: MutationObserver | null = null;
let networkRequestId = 1;
const networkResponseBodies = new Map<
  string,
  { body: string; base64Encoded: boolean }
>();
const pendingCDPRequests = new Map<
  number,
  {
    method: string;
    resolve: (result: any) => void;
    reject: (error: any) => void;
  }
>();

export async function initWebViewDebug(options: DebugButtonOptions = {}) {
  const {
    serverUrl = "http://localhost:3001",
    position = "bottom-right",
    size = 48,
    color = "#ff6b6b",
  } = options;

  // 기존 버튼이 있으면 제거
  if (debugButton) {
    debugButton.remove();
  }

  // 기존 WebSocket 연결이 있으면 닫기
  if (webviewWs) {
    webviewWs.close();
    webviewWs = null;
  }

  // 세션 생성
  try {
    const response = await fetch(`${serverUrl}/api/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error("세션 생성에 실패했습니다");
    }

    const data = (await response.json()) as {
      sessionId: string;
      webviewUrl: string;
      devtoolsUrl: string;
    };
    currentSessionId = data.sessionId;

    // + 버튼 생성
    createDebugButton(data.devtoolsUrl, position, size, color);

    // WebSocket 연결
    connectWebView(data.webviewUrl);
  } catch (error) {
    console.error("WebView Debug 초기화 실패:", error);
  }
}

function connectWebView(webviewUrl: string) {
  webviewWs = new WebSocket(webviewUrl);

  webviewWs.onopen = () => {
    console.log("WebView WebSocket connected");

    // Runtime.enable 전송
    sendCDPMessage({
      method: "Runtime.enable",
      id: messageId++,
    });

    // DOM.enable 전송
    sendCDPMessage({
      method: "DOM.enable",
      id: messageId++,
    });

    // Network.enable 전송
    sendCDPMessage({
      method: "Network.enable",
      id: messageId++,
    });

    // Console 메시지 가로채기
    interceptConsole();

    // DOM 모니터링 시작
    startDOMMonitoring();

    // 네트워크 모니터링 시작
    startNetworkMonitoring();

    // 초기 DOM 트리 전송
    sendDOMDocument();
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

function sendCDPMessage(message: any) {
  if (webviewWs && webviewWs.readyState === WebSocket.OPEN) {
    webviewWs.send(JSON.stringify(message));
  }
}

function handleCDPMessage(message: any) {
  // CDP 명령 처리
  if (message.id && message.method) {
    handleCDPCommand(message);
  } else if (message.id && message.result) {
    // 응답 처리
    const pending = pendingCDPRequests.get(message.id);
    if (pending) {
      pending.resolve(message.result);
      pendingCDPRequests.delete(message.id);
    }
  } else if (message.id && message.error) {
    console.error("CDP error:", message.error);
    const pending = pendingCDPRequests.get(message.id);
    if (pending) {
      pending.reject(message.error);
      pendingCDPRequests.delete(message.id);
    }
  }
}

function handleCDPCommand(message: any) {
  const { method, id, params } = message;

  switch (method) {
    case "DOM.getDocument":
      sendCDPMessage({
        id,
        result: {
          root: convertDOMNodeToCDP(document.documentElement),
        },
      });
      break;

    case "DOM.getAttributes":
      if (params && params.nodeId) {
        const node = getNodeById(params.nodeId);
        if (node && node.nodeType === 1) {
          const attrs: string[] = [];
          for (let i = 0; i < (node as Element).attributes.length; i++) {
            const attr = (node as Element).attributes[i];
            attrs.push(attr.name, attr.value);
          }
          sendCDPMessage({
            id,
            result: { attributes: attrs },
          });
        }
      }
      break;

    case "DOM.describeNode":
      if (params && params.nodeId) {
        const node = getNodeById(params.nodeId);
        if (node) {
          sendCDPMessage({
            id,
            result: {
              node: convertDOMNodeToCDP(node),
            },
          });
        }
      }
      break;

    case "Network.getResponseBody":
      if (params && params.requestId) {
        const responseBody = networkResponseBodies.get(params.requestId);
        if (responseBody) {
          sendCDPMessage({
            id,
            result: {
              body: responseBody.body,
              base64Encoded: responseBody.base64Encoded,
            },
          });
        } else {
          sendCDPMessage({
            id,
            error: {
              code: -32602,
              message: "Response body not found",
            },
          });
        }
      }
      break;

    default:
      // 알 수 없는 명령에 대한 기본 응답
      sendCDPMessage({
        id,
        result: {},
      });
  }
}

// DOM 노드를 CDP 형식으로 변환
function convertDOMNodeToCDP(node: Node, nodeId: number = 1): any {
  const result: any = {
    nodeId: nodeId,
    nodeType: node.nodeType,
    nodeName: node.nodeName,
    localName: node.nodeName.toLowerCase(),
    nodeValue: node.nodeType === 3 ? node.nodeValue : null,
  };

  if (node.nodeType === 1) {
    const element = node as Element;
    result.attributes = [];
    for (let i = 0; i < element.attributes.length; i++) {
      const attr = element.attributes[i];
      result.attributes.push(attr.name, attr.value);
    }

    if (element.children.length > 0) {
      result.children = [];
      let childId = nodeId + 1;
      for (let i = 0; i < element.children.length; i++) {
        const child = element.children[i];
        result.children.push(convertDOMNodeToCDP(child, childId));
        childId += countNodes(child);
      }
    }
  } else if (node.nodeType === 3) {
    result.nodeValue = node.nodeValue;
  }

  return result;
}

function countNodes(node: Node): number {
  let count = 1;
  if (node.nodeType === 1) {
    const element = node as Element;
    for (let i = 0; i < element.children.length; i++) {
      count += countNodes(element.children[i]);
    }
  }
  return count;
}

let nodeIdMap = new WeakMap<Node, number>();
let nextNodeId = 1;

function getNodeById(nodeId: number): Node | null {
  // 간단한 구현: 전체 DOM을 순회하여 찾기
  function findNode(root: Node, targetId: number): Node | null {
    let id = nodeIdMap.get(root);
    if (!id) {
      id = nextNodeId++;
      nodeIdMap.set(root, id);
    }
    if (id === targetId) return root;

    if (root.nodeType === 1) {
      const element = root as Element;
      for (let i = 0; i < element.children.length; i++) {
        const found = findNode(element.children[i], targetId);
        if (found) return found;
      }
    }
    return null;
  }

  return findNode(document.documentElement, nodeId);
}

function startDOMMonitoring() {
  if (domObserver) {
    domObserver.disconnect();
  }

  domObserver = new MutationObserver((mutations) => {
    sendCDPMessage({
      method: "DOM.documentUpdated",
      params: {},
    });

    // DOM 변경 후 전체 문서 다시 전송
    setTimeout(() => {
      sendDOMDocument();
    }, 100);
  });

  domObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeOldValue: false,
  });
}

function sendDOMDocument() {
  if (!webviewWs || webviewWs.readyState !== WebSocket.OPEN) {
    return;
  }

  const root = convertDOMNodeToCDP(document.documentElement);

  sendCDPMessage({
    method: "DOM.setChildNodes",
    params: {
      parentId: 0,
      nodes: [root],
    },
  });
}

function startNetworkMonitoring() {
  // fetch 가로채기
  const originalFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
    const requestId = networkRequestId++;
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
        ? input.href
        : input.url;
    const method = init?.method || "GET";

    // 요청 시작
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

      // 헤더 변환
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });

      // 응답 수신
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

      // 응답 본문 읽기
      const contentType = response.headers.get("content-type") || "";
      const isBinary =
        !contentType.startsWith("text/") &&
        !contentType.includes("json") &&
        !contentType.includes("xml") &&
        !contentType.includes("javascript");

      let responseBody: string;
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
        base64Encoded,
      });

      // Network.dataReceived 이벤트 전송 (청크 단위로)
      const chunkSize = 1024 * 64; // 64KB 청크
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

      // 응답 본문도 함께 전송 (자동으로 표시되도록)
      sendCDPMessage({
        method: "Network.responseBodyAvailable",
        params: {
          requestId: String(requestId),
          body: responseBody,
          base64Encoded: base64Encoded,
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

  // XMLHttpRequest 가로채기
  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null
  ) {
    (this as any)._debugMethod = method;
    (this as any)._debugUrl = typeof url === "string" ? url : url.href;
    (this as any)._debugRequestId = networkRequestId++;
    return originalXHROpen.call(
      this,
      method,
      url,
      async ?? true,
      username,
      password
    );
  };

  XMLHttpRequest.prototype.send = function (
    body?: Document | XMLHttpRequestBodyInit | null
  ) {
    const requestId = (this as any)._debugRequestId;
    const method = (this as any)._debugMethod;
    const url = (this as any)._debugUrl;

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

        let responseBody: string;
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
          base64Encoded,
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

  console.log = (...args: any[]) => {
    originalLog.apply(console, args);
    sendConsoleMessage("log", args);
  };

  console.error = (...args: any[]) => {
    originalError.apply(console, args);
    sendConsoleMessage("error", args);
  };

  console.warn = (...args: any[]) => {
    originalWarn.apply(console, args);
    sendConsoleMessage("warn", args);
  };

  console.info = (...args: any[]) => {
    originalInfo.apply(console, args);
    sendConsoleMessage("info", args);
  };

  console.debug = (...args: any[]) => {
    originalDebug.apply(console, args);
    sendConsoleMessage("debug", args);
  };
}

function sendConsoleMessage(type: string, args: any[]) {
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

function createDebugButton(
  devtoolsUrl: string,
  position: string,
  size: number,
  color: string
) {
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

  debugButton.addEventListener("mouseenter", () => {
    if (debugButton) {
      debugButton.style.transform = "scale(1.1)";
      debugButton.style.boxShadow = "0 4px 12px rgba(0, 0, 0, 0.4)";
    }
  });

  debugButton.addEventListener("mouseleave", () => {
    if (debugButton) {
      debugButton.style.transform = "scale(1)";
      debugButton.style.boxShadow = "0 2px 8px rgba(0, 0, 0, 0.3)";
    }
  });

  debugButton.addEventListener("click", () => {
    // 새 창으로 DevTools 열기
    window.open(devtoolsUrl, "_blank", "width=1200,height=800");
  });

  document.body.appendChild(debugButton);
}

export function removeDebugButton() {
  if (debugButton) {
    debugButton.remove();
    debugButton = null;
  }
  if (domObserver) {
    domObserver.disconnect();
    domObserver = null;
  }
  if (webviewWs) {
    webviewWs.close();
    webviewWs = null;
  }
  currentSessionId = null;
  pendingCDPRequests.clear();
}

export function getCurrentSessionId(): string | null {
  return currentSessionId;
}
