import { useState } from "react";

export function Confirm(props: {
  title: string;
  text: string;
  confirmLabel: string;
  danger?: boolean;
  requireType?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  const ok = !props.requireType || typed.trim().toLowerCase() === props.requireType;
  return (
    <div className="modal-back" onClick={props.onCancel}>
      <div className="modal small-modal" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === "Escape" && props.onCancel()}>
        <h2>{props.title}</h2>
        <p>{props.text}</p>
        {props.requireType && (
          <label className="field">
            <span className="small muted">Для подтверждения введите «{props.requireType}»</span>
            <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
        )}
        <div className="modal-actions">
          <button className="btn" onClick={props.onCancel} autoFocus={!props.requireType}>
            Отмена
          </button>
          <button className={`btn ${props.danger ? "danger" : "primary"}`} disabled={!ok} onClick={props.onConfirm}>
            {props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
