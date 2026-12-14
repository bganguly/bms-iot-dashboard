import { useState } from "react";

const SAMPLES = [
  "Which zone has the highest CO₂?",
  "Which zones are occupied?",
  "Is any zone overheating?",
  "Which zones have HVAC active?",
  "Which zone needs ventilation most urgently?",
];

interface Props {
  apiUrl: string;
}

export function NLQuery({ apiUrl }: Props) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);

  const ask = async (q = question) => {
    if (!q.trim() || !apiUrl) return;
    setQuestion(q);
    setLoading(true);
    setAnswer("");
    try {
      const res = await fetch(`${apiUrl}/query`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      });
      const { answer: a } = await res.json();
      setAnswer(a ?? "No response");
    } catch {
      setAnswer("Error contacting Bedrock. Check API URL config.");
    } finally {
      setLoading(false);
    }
  };

  const chipStyle: React.CSSProperties = {
    padding: "3px 10px",
    fontSize: "0.72rem",
    borderRadius: "20px",
    border: "1px solid #334155",
    background: "#0f172a",
    color: "#94a3b8",
    cursor: "pointer",
    whiteSpace: "nowrap",
  };

  return (
    <div
      style={{
        background: "#1e293b",
        border: "1px solid #334155",
        borderRadius: "12px",
        padding: "16px",
      }}
    >
      <h2
        style={{
          margin: "0 0 4px",
          fontSize: "1rem",
          color: "#94a3b8",
          textTransform: "uppercase",
          letterSpacing: "0.08em",
        }}
      >
        Ask Claude (Bedrock)
      </h2>
      <p style={{ margin: "0 0 10px", fontSize: "0.75rem", color: "#475569" }}>
        Uses latest sensor snapshot · tap a suggestion or type your own
      </p>
      <div
        style={{
          display: "flex",
          gap: "6px",
          flexWrap: "wrap",
          marginBottom: "10px",
        }}
      >
        {SAMPLES.map((s) => (
          <button key={s} style={chipStyle} onClick={() => ask(s)}>
            {s}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && ask()}
          placeholder="Ask about any zone…"
          style={{
            flex: 1,
            background: "#0f172a",
            border: "1px solid #334155",
            borderRadius: "8px",
            padding: "8px 12px",
            color: "#e2e8f0",
            fontSize: "0.85rem",
          }}
        />
        <button
          onClick={() => ask()}
          disabled={loading || !question.trim()}
          className={`ask-btn${loading ? " loading" : ""}`}
        >
          {loading ? "···" : "Ask"}
        </button>
      </div>
      {answer && (
        <div
          style={{
            background: "#0f172a",
            borderRadius: "8px",
            padding: "12px",
            fontSize: "0.85rem",
            color: "#cbd5e1",
            lineHeight: 1.6,
            whiteSpace: "pre-wrap",
          }}
        >
          {answer}
        </div>
      )}
    </div>
  );
}
