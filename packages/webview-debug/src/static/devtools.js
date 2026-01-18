// DevTools 클라이언트 스크립트
(function () {
  const sessionId = window.DEBUG_SESSION_ID;
  const port = window.DEBUG_PORT || 3001;
  const wsUrl = "ws://localhost:" + port + "/ws/devtools/" + sessionId;
  let devtoolsWs = null;
  let reconnectAttempts = 0;
  const maxReconnectAttempts = 5;
  let messageId = 1;

  // 탭 전환
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      const tabName = tab.dataset.tab;
      document
        .querySelectorAll(".tab")
        .forEach((t) => t.classList.remove("active"));
      document
        .querySelectorAll(".tab-panel")
        .forEach((p) => p.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(tabName + "-panel").classList.add("active");
    });
  });

  function connectDevTools() {
    devtoolsWs = new WebSocket(wsUrl);

    devtoolsWs.onopen = () => {
      console.log("DevTools WebSocket connected");
      reconnectAttempts = 0;
      updateStatus("connected", "연결됨");

      // Runtime.enable 전송
      sendCDPMessage({
        method: "Runtime.enable",
        id: messageId++,
      });

      // Network.enable 전송
      sendCDPMessage({
        method: "Network.enable",
        id: messageId++,
      });
    };

    devtoolsWs.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === "cdp-message") {
          handleCDPMessage(message.data);
        }
      } catch (e) {
        console.error("Error handling message:", e);
      }
    };

    devtoolsWs.onerror = (error) => {
      console.error("DevTools WebSocket error:", error);
      updateStatus("disconnected", "연결 오류");
    };

    devtoolsWs.onclose = () => {
      console.log("DevTools WebSocket closed");
      updateStatus("disconnected", "연결 끊김");

      if (reconnectAttempts < maxReconnectAttempts) {
        reconnectAttempts++;
        setTimeout(connectDevTools, 1000 * reconnectAttempts);
      }
    };
  }

  function sendCDPMessage(message) {
    if (devtoolsWs && devtoolsWs.readyState === WebSocket.OPEN) {
      devtoolsWs.send(
        JSON.stringify({
          type: "cdp-message",
          data: message,
        })
      );
    }
  }

  function handleCDPMessage(message) {
    if (message.method === "Runtime.consoleAPICalled") {
      handleConsoleMessage(message.params);
    } else if (message.method === "Network.requestWillBeSent") {
      handleNetworkRequest(message.params);
    } else if (message.method === "Network.responseReceived") {
      handleNetworkResponse(message.params);
    } else if (message.method === "Network.dataReceived") {
      handleNetworkDataReceived(message.params);
    } else if (message.method === "Network.loadingFinished") {
      handleNetworkFinished(message.params);
    } else if (message.method === "Network.loadingFailed") {
      handleNetworkFailed(message.params);
    } else if (message.method === "Network.responseBodyAvailable") {
      handleNetworkResponseBodyAvailable(message.params);
    } else if (message.id && message.result) {
      const idStr = message.id.toString();
      if (idStr.startsWith("getResponseBody_")) {
        const requestId = idStr.replace("getResponseBody_", "");
        handleNetworkResponseBody(requestId, message.result);
      }
    }
  }

  function handleConsoleMessage(params) {
    const consoleEl = document.getElementById("console");
    const emptyState = document.getElementById("console-empty");
    if (emptyState) {
      emptyState.remove();
    }

    const type = params.type || "log";
    const args = params.args || [];
    const timestamp = new Date().toLocaleTimeString();

    const logEl = document.createElement("div");
    logEl.className = "log " + type;

    const timeEl = document.createElement("span");
    timeEl.className = "log-time";
    timeEl.textContent = timestamp;

    const contentEl = document.createElement("span");
    contentEl.className = "log-content";
    contentEl.textContent = args
      .map((arg) => {
        if (arg.type === "string") return arg.value;
        if (arg.type === "number") return String(arg.value);
        if (arg.type === "object") return JSON.stringify(arg.value, null, 2);
        return String(arg.value);
      })
      .join(" ");

    logEl.appendChild(timeEl);
    logEl.appendChild(contentEl);
    consoleEl.appendChild(logEl);

    // 스크롤을 맨 아래로
    consoleEl.scrollTop = consoleEl.scrollHeight;
  }

  const networkRequests = new Map();

  function handleNetworkRequest(params) {
    const requestId = params.requestId;
    networkRequests.set(requestId, {
      ...params,
      status: "pending",
      startTime: params.timestamp,
    });
    updateNetworkTab();
  }

  function handleNetworkResponse(params) {
    const requestId = params.requestId;
    const request = networkRequests.get(requestId);
    if (request) {
      request.status = "completed";
      request.response = params.response;
      request.responseTime = params.timestamp;
      networkRequests.set(requestId, request);
      updateNetworkTab();
    }
  }

  function handleNetworkFinished(params) {
    const requestId = params.requestId;
    const request = networkRequests.get(requestId);
    if (request) {
      request.finished = true;
      request.finishTime = params.timestamp;
      networkRequests.set(requestId, request);
      // 응답 본문 자동으로 가져오기
      if (!request.responseBody) {
        sendCDPMessage({
          method: "Network.getResponseBody",
          params: { requestId: requestId },
          id: "getResponseBody_" + requestId,
        });
      }
      updateNetworkTab();
    }
  }

  function handleNetworkFailed(params) {
    const requestId = params.requestId;
    const request = networkRequests.get(requestId);
    if (request) {
      request.status = "failed";
      request.error = params.errorText;
      networkRequests.set(requestId, request);
      updateNetworkTab();
    }
  }

  function handleNetworkDataReceived(params) {
    const requestId = params.requestId;
    const request = networkRequests.get(requestId);
    if (request) {
      request.dataReceived = (request.dataReceived || 0) + params.dataLength;
      networkRequests.set(requestId, request);
    }
  }

  function handleNetworkResponseBodyAvailable(params) {
    const requestId = params.requestId;
    const request = networkRequests.get(requestId);
    if (request) {
      request.responseBody = params.body;
      request.base64Encoded = params.base64Encoded;
      networkRequests.set(requestId, request);
      // 기존 details가 있으면 업데이트
      const existingDetails = document.querySelector(
        '.network-details[data-request-id="' + requestId + '"]'
      );
      if (existingDetails) {
        const bodyPre = existingDetails.querySelector(".response-body-content");
        if (bodyPre) {
          if (params.base64Encoded) {
            bodyPre.textContent = "(Base64 encoded)";
          } else {
            bodyPre.textContent = params.body;
          }
        }
      }
      updateNetworkTab();
    }
  }

  function handleNetworkResponseBody(requestId, result) {
    const request = networkRequests.get(requestId);
    if (request) {
      request.responseBody = result.body;
      request.base64Encoded = result.base64Encoded;
      networkRequests.set(requestId, request);
      // 기존 details가 있으면 업데이트
      const existingDetails = document.querySelector(
        '.network-details[data-request-id="' + requestId + '"]'
      );
      if (existingDetails) {
        const bodyPre = existingDetails.querySelector(".response-body-content");
        if (bodyPre) {
          if (result.base64Encoded) {
            bodyPre.textContent = "(Base64 encoded)";
          } else {
            bodyPre.textContent = result.body;
          }
        }
      }
      updateNetworkTab();
    }
  }

  function updateNetworkTab() {
    const networkEl = document.getElementById("network");
    const emptyState = document.getElementById("network-empty");
    if (emptyState && networkRequests.size > 0) {
      emptyState.remove();
    }

    if (!networkEl) return;

    networkEl.innerHTML = "";
    networkRequests.forEach((request, requestId) => {
      const row = document.createElement("div");
      row.className = "network-row";
      row.dataset.requestId = requestId;
      row.style.cssText =
        "padding: 8px; border-bottom: 1px solid #3e3e42; cursor: pointer;";
      row.addEventListener("click", () =>
        showNetworkDetails(requestId, request)
      );

      const method = document.createElement("span");
      method.textContent = request.request?.method || "GET";
      method.style.cssText =
        "color: #4ec9b0; min-width: 50px; font-weight: 500;";

      const url = document.createElement("span");
      url.textContent = request.request?.url || "";
      url.style.cssText = "flex: 1; color: #d4d4d4; word-break: break-all;";

      const status = document.createElement("span");
      if (request.response) {
        status.textContent = request.response.status;
        status.style.cssText =
          request.response.status >= 400
            ? "color: #f48771; min-width: 50px;"
            : "color: #4ec9b0; min-width: 50px;";
      } else if (request.status === "pending") {
        status.textContent = "...";
        status.style.cssText = "color: #858585; min-width: 50px;";
      } else if (request.status === "failed") {
        status.textContent = "Failed";
        status.style.cssText = "color: #f48771; min-width: 50px;";
      }

      row.appendChild(method);
      row.appendChild(url);
      row.appendChild(status);
      networkEl.appendChild(row);
    });
  }

  function showNetworkDetails(requestId, request) {
    // 응답 본문이 없으면 가져오기
    if (!request.responseBody && request.finished) {
      sendCDPMessage({
        method: "Network.getResponseBody",
        params: { requestId: requestId },
        id: "getResponseBody_" + requestId,
      });
    }

    // 기존 details 제거
    const existing = document.querySelector(".network-details");
    if (existing) {
      existing.remove();
    }

    const details = document.createElement("div");
    details.className = "network-details";
    details.dataset.requestId = requestId;
    details.style.cssText =
      "padding: 16px; background: #252526; border-top: 1px solid #3e3e42;";

    const requestDiv = document.createElement("div");
    requestDiv.style.cssText = "margin-bottom: 12px;";
    requestDiv.innerHTML = '<strong style="color: #4ec9b0;">Request:</strong>';

    const requestInfo = document.createElement("div");
    requestInfo.style.cssText =
      "margin-top: 4px; font-family: monospace; font-size: 12px;";
    requestInfo.innerHTML =
      "<div><strong>Method:</strong> " +
      (request.request?.method || "GET") +
      "</div>" +
      "<div><strong>URL:</strong> " +
      (request.request?.url || "") +
      "</div>" +
      '<div><strong>Headers:</strong> <pre style="background: #1e1e1e; padding: 4px; border-radius: 3px; margin-top: 4px;">' +
      JSON.stringify(request.request?.headers || {}, null, 2) +
      "</pre></div>";
    requestDiv.appendChild(requestInfo);

    const responseDiv = document.createElement("div");
    responseDiv.style.cssText = "margin-bottom: 12px;";
    responseDiv.innerHTML =
      '<strong style="color: #4ec9b0;">Response:</strong>';

    const responseInfo = document.createElement("div");
    responseInfo.style.cssText =
      "margin-top: 4px; font-family: monospace; font-size: 12px;";

    const statusDiv = document.createElement("div");
    statusDiv.innerHTML =
      "<div><strong>Status:</strong> " +
      (request.response?.status || "N/A") +
      " " +
      (request.response?.statusText || "") +
      "</div>";

    const headersDiv = document.createElement("div");
    headersDiv.innerHTML =
      '<div><strong>Headers:</strong> <pre style="background: #1e1e1e; padding: 4px; border-radius: 3px; margin-top: 4px;">' +
      JSON.stringify(request.response?.headers || {}, null, 2) +
      "</pre></div>";

    const bodyDiv = document.createElement("div");
    bodyDiv.style.cssText = "margin-top: 8px;";
    bodyDiv.innerHTML = "<div><strong>Body:</strong></div>";

    const bodyPre = document.createElement("pre");
    bodyPre.className = "response-body-content";
    bodyPre.style.cssText =
      "background: #1e1e1e; padding: 8px; border-radius: 4px; overflow: auto; max-height: 300px; margin-top: 4px; white-space: pre-wrap; word-wrap: break-word;";
    if (request.responseBody) {
      if (request.base64Encoded) {
        bodyPre.textContent = "(Base64 encoded)";
      } else {
        bodyPre.textContent = request.responseBody;
      }
    } else {
      bodyPre.textContent = "Loading...";
    }
    bodyDiv.appendChild(bodyPre);

    responseInfo.appendChild(statusDiv);
    responseInfo.appendChild(headersDiv);
    responseInfo.appendChild(bodyDiv);
    responseDiv.appendChild(responseInfo);

    details.appendChild(requestDiv);
    details.appendChild(responseDiv);

    // 클릭한 row 다음에 details 추가
    const clickedRow = document.querySelector(
      '[data-request-id="' + requestId + '"]'
    );
    if (clickedRow && clickedRow.parentNode) {
      clickedRow.parentNode.insertBefore(details, clickedRow.nextSibling);
    }
  }

  function updateStatus(status, text) {
    const statusEl = document.getElementById("status");
    statusEl.className = "status " + status;
    statusEl.textContent = text;
  }

  // WebView 연결 확인
  function checkWebViewConnection() {
    fetch("http://localhost:" + port + "/api/sessions/" + sessionId + "/status")
      .then((res) => res.json())
      .then((data) => {
        if (data.webviewConnected) {
          updateStatus("connected", "WebView 연결됨");
        } else {
          updateStatus("disconnected", "WebView 연결 대기 중...");
          setTimeout(checkWebViewConnection, 2000);
        }
      })
      .catch(() => {
        updateStatus("disconnected", "서버 연결 오류");
        setTimeout(checkWebViewConnection, 2000);
      });
  }

  connectDevTools();
  checkWebViewConnection();
})();
