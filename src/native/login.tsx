import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type FormEvent } from "react";
import { ModelFace } from "./face-model";
import { Button, Field, Sheet, Tabs, toast } from "./kit";
import { get, post, WireError, words } from "./wire";

type Way = "in" | "up" | "code" | "forgot" | "reset" | "letter" | "letter-code" | "second";
interface Papers { id: string; privacyHtml: string; termsHtml: string }
function problem(status: number, row: { code?: string; message?: string }): string {
  const { code = "", message = "" } = row;
  if (status === 0) return message;
  if (code.startsWith("USER_ALREADY_EXISTS") || /already exists/i.test(message)) return "Такая почта уже есть. Войдите.";
  if (code === "INVALID_EMAIL_OR_PASSWORD") return "Неверная почта или пароль.";
  if (code === "PASSWORD_TOO_SHORT") return "Пароль не короче 8 символов.";
  if (code === "INVALID_EMAIL" || /invalid email/i.test(message)) return "Проверьте адрес почты.";
  if (message === "LEGAL_VERSION_REQUIRED") return "Документы обновились. Примите новую редакцию.";
  if (/^[А-ЯЁ]/.test(message)) return message;
  return status === 401 ? "Неверная почта или пароль." : status === 429 ? "Слишком много попыток. Подождите немного." : "Не удалось войти. Попробуйте ещё раз.";
}
/** One step of a sign-in. The session itself never comes here: the program keeps it. */
async function door(step: string, body: Record<string, unknown>, proof = false, legal?: string) {
  const answer = await invoke<{ status: number; body: { code?: string; message?: string; secondStep?: boolean; ticket?: string; ways?: string[] } | null }>("wire_door", { step, body, proof: proof ? await invoke<string>("wire_proof") : null, legal: legal ?? null });
  if (answer.status < 200 || answer.status >= 300) throw new WireError(answer.status, problem(answer.status, answer.body ?? {}));
  return answer.body?.secondStep && answer.body.ticket ? { ticket: answer.body.ticket, ways: answer.body.ways?.length ? answer.body.ways : ["app"] } : null;
}
export const wayName = (way: string) => (way === "app" ? "Приложение" : way === "mail" ? "Почта" : "Резервный код");

export function Login({ onDone, onSite }: { onDone: () => void; onSite: () => void }) {
  const [way, setWay] = useState<Way>("in"), [name, setName] = useState(""), [email, setEmail] = useState(""), [password, setPassword] = useState(""), [code, setCode] = useState(""), [held, setHeld] = useState<{ ticket: string; ways: string[] } | null>(null), [by, setBy] = useState("app"), [trust, setTrust] = useState(false), [agreed, setAgreed] = useState(false), [papers, setPapers] = useState<Papers | null>(null), [read, setRead] = useState<"" | "privacy" | "terms">(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { if (way === "up" && !papers) void get<{ legal: Papers | null }>("/login").then((row) => setPapers(row.legal)).catch((e) => setError(words(e))); }, [way, papers]);
  const to = (next: Way) => { setWay(next); setError(""); setCode(""); }, address = email.trim().toLowerCase(), mail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
  const run = async (work: () => Promise<unknown>) => { if (busy) return; setBusy(true); setError(""); try { await work(); } catch (e) { setError(words(e)); if (/Документы/.test(words(e))) { setAgreed(false); setPapers(null); } } setBusy(false); };
  const through = (next: { ticket: string; ways: string[] } | null) => { if (!next) { onDone(); return; } setHeld(next); setBy(next.ways[0] ?? "app"); to("second"); };
  const ready = way === "in" ? mail && password.length > 0 : way === "up" ? name.trim() && mail && password.length >= 8 && agreed && papers : way === "forgot" || way === "letter" ? mail : way === "reset" ? code.length === 6 && password.length >= 8 : way === "second" && by === "spare" ? code.replace(/[^a-z0-9]/gi, "").length === 10 : code.length === 6;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    void run(async () => {
      if (way === "in") through(await door("sign-in/email", { email: address, password }, true));
      else if (way === "up") { await door("sign-up/email", { name: name.trim(), email: address, password }, true, papers?.id); await post("/account", { action: "mail-code" }).catch(() => {}); to("code"); }
      else if (way === "code") { await post("/account", { action: "mail-confirm", code }); onDone(); }
      else if (way === "letter") { await door("mail-in/start", { email: address }, true); to("letter-code"); }
      else if (way === "letter-code") through(await door("mail-in/finish", { email: address, code }));
      else if (way === "forgot") { await post("/login", { action: "reset-code", email: address, proof: await invoke<string>("wire_proof") }); setPassword(""); to("reset"); }
      else if (way === "reset") { await post("/login", { action: "reset", email: address, code, password, proof: await invoke<string>("wire_proof") }); toast("Пароль изменён"); through(await door("sign-in/email", { email: address, password }, true)); }
      else if (held) { await door("second-step/pass", { ticket: held.ticket, way: by, code: code.trim().toLowerCase(), trust }); onDone(); }
    });
  };
  const digits = <Field label={way === "second" && by === "spare" ? "Резервный код" : "Код из шести цифр"} inputMode={by === "spare" && way === "second" ? "text" : "numeric"} autoComplete="one-time-code" autoFocus value={code} onChange={(event) => setCode(way === "second" && by === "spare" ? event.target.value.slice(0, 14) : event.target.value.replace(/\D/g, "").slice(0, 6))} />;
  const mailField = <Field label="Почта" type="email" autoComplete="email" autoFocus value={email} onChange={(event) => setEmail(event.target.value)} />;
  const TITLE: Record<Way, string> = { in: "С возвращением", up: "Новый аккаунт", code: "Подтвердите почту", forgot: "Новый пароль", reset: "Код и новый пароль", letter: "Вход по коду", "letter-code": "Код отправлен", second: "Второй шаг" };
  const NOTE: Partial<Record<Way, string>> = { code: `Код отправлен на ${address}.`, "letter-code": `Письмо с кодом ушло на ${address}.`, forgot: "Пришлём код на почту аккаунта.", letter: "Пришлём код на почту. Пароль не понадобится.", second: "Пароль верный. Осталось подтвердить, что это вы." };
  return (
    <div className="login">
      <div className="login-face"><ModelFace name="" variant="pebble" mood={error ? "oops" : busy ? "think" : "happy"} size={104} /></div>
      <form className="glass login-card" onSubmit={submit} key={way === "in" || way === "up" ? "door" : way}>
        <div><h1>{TITLE[way]}</h1>{NOTE[way] && <p className="muted">{NOTE[way]}</p>}</div>
        {(way === "in" || way === "up") && <Tabs label="Вход или регистрация" value={way} onChange={(next) => to(next)} items={[["in", "Войти"], ["up", "Создать"]] as const} />}
        {way === "second" && held && held.ways.length > 1 && <Tabs label="Как подтвердить" value={by} onChange={(next) => { setBy(next); setCode(""); if (next === "mail") void run(() => door("second-step/mail", { ticket: held.ticket })); }} items={held.ways.map((one) => [one, wayName(one)] as const)} />}
        {way === "up" && <Field label="Имя" autoComplete="name" value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />}
        {(way === "in" || way === "up" || way === "forgot" || way === "letter") && mailField}
        {(way === "code" || way === "reset" || way === "letter-code" || way === "second") && digits}
        {(way === "in" || way === "up" || way === "reset") && <Field label={way === "reset" ? "Новый пароль" : "Пароль"} type="password" autoComplete={way === "in" ? "current-password" : "new-password"} value={password} onChange={(event) => setPassword(event.target.value)} hint={way === "in" ? undefined : "Не короче 8 символов"} />}
        {way === "up" && <label className="check"><input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} /><span>Принимаю <button type="button" className="link" onClick={() => setRead("terms")}>условия</button> и <button type="button" className="link" onClick={() => setRead("privacy")}>политику данных</button></span></label>}
        {way === "second" && <label className="check"><input type="checkbox" checked={trust} onChange={(event) => setTrust(event.target.checked)} />Не спрашивать код на этом компьютере</label>}
        {error && <p className="err" role="alert">{error}</p>}
        <Button look="main" type="submit" busy={busy} disabled={!ready} className="full">{way === "in" ? "Войти" : way === "up" ? "Создать аккаунт" : way === "forgot" || way === "letter" ? "Прислать код" : way === "reset" ? "Сохранить и войти" : "Подтвердить"}</Button>
        {way === "in" ? <div className="row center"><Button look="plain" className="small" onClick={() => to("letter")}>Войти по коду из письма</Button><Button look="plain" className="small" onClick={() => to("forgot")}>Забыли пароль?</Button></div> : way === "code" ? <Button look="plain" onClick={onDone}>Позже</Button> : way !== "up" && <Button look="plain" onClick={() => to("in")}>Назад</Button>}
      </form>
      <Button look="plain" icon="public" onClick={onSite}>Google, Telegram или QR на странице сайта</Button>
      {read && papers && <Sheet wide title={read === "terms" ? "Условия" : "Политика данных"} onClose={() => setRead("")}><Paper html={read === "terms" ? papers.termsHtml : papers.privacyHtml} /></Sheet>}
    </div>
  );
}
import DOMPurify from "dompurify";
const Paper = ({ html }: { html: string }) => <div className="md" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form"], FORBID_ATTR: ["style"] }) }} />;
