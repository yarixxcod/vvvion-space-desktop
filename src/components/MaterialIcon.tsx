import "@material-symbols/font-500/rounded.css";

export function MaterialIcon({ name, size }: { name: string; size?: number }) {
  return <span className="material-symbols-rounded" aria-hidden="true" style={{ fontSize: size }}>{name}</span>;
}
