import { useEffect } from "react";
import "./App.css";

declare global {
  interface Window {
    removeDebugButton?: () => void;
  }
}

function App() {
  useEffect(() => {
    // 클라이언트 라이브러리 로드 - 자동으로 WebSocket 연결됨
    const script = document.createElement("script");
    script.src = "http://localhost:3001/client.js";
    document.head.appendChild(script);
  }, []);

  const handleClick = () => {
    console.log("아배고프다");
    fetch("https://jsonplaceholder.typicode.com/todos/1")
      .then((res) => res.json())
      .then((data) => console.log(data));
  };

  return (
    <div className="app">
      <div className="screen-container">
        <div className="screen-content" onClick={handleClick}>
          <h1 className="screen-title">화면 아무거나</h1>
        </div>
      </div>
    </div>
  );
}

export default App;
