const ZONES = ["A1", "A2", "B1", "B2", "C1", "C2", "D1", "D2"];

interface Props {
  selected: string;
  onChange: (zone: string) => void;
}

export function ZoneSelector({ selected, onChange }: Props) {
  return (
    <div className="app-zone-header">
      <span className="app-zone-label">Zone:</span>
      {ZONES.map((z) => (
        <button
          key={z}
          onClick={() => onChange(z)}
          className={`app-zone-btn${selected === z ? " app-zone-btn--active" : ""}`}
        >
          {z}
        </button>
      ))}
    </div>
  );
}
