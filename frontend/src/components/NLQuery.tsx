import { useState } from 'react';

interface Props { apiUrl: string; }

export function NLQuery({ apiUrl }: Props) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [loading, setLoading] = useState(false);

  const ask = async () => {
    if (!question.trim() || !apiUrl) return;
    setLoading(true);
    setAnswer('');
    try {
      const res = await fetch(`${apiUrl}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      });
      const { answer: a } = await res.json();
      setAnswer(a ?? 'No response');
    } catch {
      setAnswer('Error contacting Bedrock. Check API URL config.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ background: '#1e293b', border: '1px solid #334155', borderRadius: '12px', padding: '16px' }}>
      <h2 style={{ margin: '0 0 12px', fontSize: '1rem', color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Ask Claude (Bedrock)
      </h2>
      <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
        <input
          value={question}
          onChange={e => setQuestion(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && ask()}
          placeholder="Which zone has the highest CO₂?"
          style={{ flex: 1, background: '#0f172a', border: '1px solid #334155', borderRadius: '8px', padding: '8px 12px', color: '#e2e8f0', fontSize: '0.85rem' }}
        />
        <button
          onClick={ask}
          disabled={loading || !question.trim()}
          style={{ padding: '8px 16px', background: '#6366f1', border: 'none', borderRadius: '8px', color: '#fff', cursor: loading ? 'not-allowed' : 'pointer', fontWeight: 600, opacity: loading ? 0.6 : 1 }}
        >
          {loading ? '…' : 'Ask'}
        </button>
      </div>
      {answer && (
        <div style={{ background: '#0f172a', borderRadius: '8px', padding: '12px', fontSize: '0.85rem', color: '#cbd5e1', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
          {answer}
        </div>
      )}
    </div>
  );
}
