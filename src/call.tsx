import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { api, type SiteCall, type HeaderAction } from "./api";
import { Face } from "./components/Face";
import { MaterialIcon } from "./components/MaterialIcon";
import { useKept } from "./site-state";
import "./call.css";

/** A call that rings while the person works in another program. */
function Ring() {
  const call = useKept<SiteCall | null>("site-call", api.siteCall, null);
  const act = (action: HeaderAction) => () => void api.header(action).catch(() => {});
  useEffect(() => {
    const noMenu = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("contextmenu", noMenu);
    return () => window.removeEventListener("contextmenu", noMenu);
  }, []);
  if (call?.phase !== "incoming") return null;
  return (
    <main className="ring" role="alertdialog" aria-label={`Входящий звонок: ${call.name}`}>
      <button className="ring-who" onClick={act("call-open")} title="Открыть VVVion Space">
        <Face name={call.name} image={call.image} size={52} />
        <span><b>{call.name}</b><small>{call.video ? "Входящий видеозвонок" : "Входящий звонок"}</small></span>
      </button>
      <div>
        <button className="end" onClick={act("call-end")}><MaterialIcon name="call_end" size={20} />Отклонить</button>
        {call.video && <button onClick={act("call-answer-voice")} aria-label="Ответить без видео" title="Ответить без видео"><MaterialIcon name="call" size={20} /></button>}
        <button className="take" onClick={act("call-answer")}><MaterialIcon name={call.video ? "videocam" : "call"} size={20} />Ответить</button>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Ring /></StrictMode>);
