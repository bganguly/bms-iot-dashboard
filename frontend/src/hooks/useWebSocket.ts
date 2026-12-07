import { useEffect, useRef, useState, useCallback } from "react";

type MessageHandler = (msg: { type: string; data: unknown }) => void;

export function useWebSocket(url: string, onMessage: MessageHandler) {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(!!url);
  const ws = useRef<WebSocket | null>(null);
  const reconnect = useRef<ReturnType<typeof setTimeout> | null>(null);

  const connect = useCallback(() => {
    if (!url) return;
    const socket = new WebSocket(url);
    ws.current = socket;
    socket.onopen = () => {
      setConnected(true);
      setConnecting(false);
    };
    socket.onclose = () => {
      setConnected(false);
      setConnecting(false);
      reconnect.current = setTimeout(connect, 3000);
    };
    socket.onerror = () => socket.close();
    socket.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {
        /* skip malformed */
      }
    };
  }, [url, onMessage]);

  useEffect(() => {
    connect();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        const s = ws.current;
        if (
          !s ||
          s.readyState === WebSocket.CLOSED ||
          s.readyState === WebSocket.CLOSING
        ) {
          if (reconnect.current) clearTimeout(reconnect.current);
          connect();
        }
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      if (reconnect.current) clearTimeout(reconnect.current);
      ws.current?.close();
    };
  }, [connect]);

  return { connected, connecting };
}
