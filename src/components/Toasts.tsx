import { useEffect, useState } from "react";

type T = { id: number; text: string };
let push: ((t: string) => void) | null = null;
const queue: string[] = [];

export function toast(text: string) {
  if (push) push(text);
  else queue.push(text);
}

export function Toasts() {
  const [items, setItems] = useState<T[]>([]);
  useEffect(() => {
    let id = 0;
    push = (text) => {
      const t = { id: ++id, text: text.slice(0, 400) };
      setItems((x) => [...x.slice(-3), t]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== t.id)), 6000);
    };
    queue.splice(0).forEach((q) => push?.(q));
    return () => {
      push = null;
    };
  }, []);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className="toast" onClick={() => setItems((x) => x.filter((i) => i.id !== t.id))}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
