import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";
import katex from "katex";
import "katex/dist/katex.min.css";
import { Marked, type Tokens } from "marked";
import { memo, useEffect, useMemo, useState, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button, copy, cx, fail, Field, Icon } from "./kit";
import { media, words } from "./wire";

/** A link: our own sections open here, everything else in the browser of the person. */
export function openLink(href: string) {
  if (/^https:\/\/vvvion\.space(\/|$)/.test(href)) { window.dispatchEvent(new CustomEvent("vv-open", { detail: href.slice(20) || "/" })); return; }
  if (/^(https?:|mailto:|tel:)/.test(href)) void invoke("wire_open", { url: href }).catch(fail);
}

const math = (text: string, block: boolean) => { try { return katex.renderToString(text, { displayMode: block, throwOnError: false, output: "html" }); } catch { return ""; } };
const plain = (text: string) => text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const marked = new Marked({
  gfm: true, breaks: true,
  extensions: [
    { name: "mathBlock", level: "block", start: (src) => src.match(/\$\$|\\\[/)?.index, tokenizer: (src) => { const found = /^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])/.exec(src); return found ? { type: "mathBlock", raw: found[0], text: (found[1] ?? found[2] ?? "").trim() } : undefined; }, renderer: (token) => `<p class="math">${math(token.text as string, true)}</p>` },
    { name: "math", level: "inline", start: (src) => src.match(/\\\(|\$/)?.index, tokenizer: (src) => { const found = /^(?:\\\(([\s\S]+?)\\\)|\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\d))/.exec(src); return found ? { type: "math", raw: found[0], text: found[1] ?? found[2] ?? "" } : undefined; }, renderer: (token) => math(token.text as string, false) },
  ],
  renderer: {
    code({ text, lang }: Tokens.Code) {
      const name = (lang ?? "").split(/\s/)[0]!.toLowerCase(), known = name && hljs.getLanguage(name);
      return `<div class="code"><div class="code-head"><span>${plain(name || "код")}</span><span>${/^(html|svg|xml)$/.test(name) && /<(svg|html|body|div|!doctype)/i.test(text) ? '<button type="button" data-view>Посмотреть</button>' : ""}<button type="button" data-copy>Копировать</button></span></div><pre><code>${known ? hljs.highlight(text, { language: name }).value : plain(text)}</code></pre></div>`;
    },
    image({ href, text }: Tokens.Image) { const src = media(href.startsWith("/api/") || href.startsWith("https://") ? href : ""); return src ? `<img src="${plain(src)}" alt="${plain(text)}" loading="lazy">` : plain(text); },
  },
});
const CLEAN = { ADD_ATTR: ["data-copy", "data-view"], FORBID_TAGS: ["style", "form", "input", "iframe"], FORBID_ATTR: ["style", "onerror", "onclick"], ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|vvmedia:|data:image\/|\/)/i };
export const toHtml = (text: string) => {
  // The lines of a formula are laid out with inline styles made by KaTeX itself.
  const body = marked.parse(text, { async: false });
  return DOMPurify.sanitize(body, body.includes("katex") ? { ...CLEAN, FORBID_ATTR: ["onerror", "onclick"] } : CLEAN);
};
export function onRichClick(event: MouseEvent) {
  const target = event.target as HTMLElement, link = target.closest("a"), key = target.closest<HTMLElement>("[data-copy]");
  const view = target.closest<HTMLElement>("[data-view]");
  if (view) window.dispatchEvent(new CustomEvent("vv-page", { detail: { title: "Предпросмотр", html: view.closest(".code")?.querySelector("code")?.textContent ?? "" } }));
  else if (key) copy(key.closest(".code")?.querySelector("code")?.textContent ?? "", "Код скопирован");
  else if (link) { event.preventDefault(); openLink(link.getAttribute("href") ?? ""); }
}
export const Markdown = memo(function Markdown({ text, className }: { text: string; className?: string }) {
  const html = useMemo(() => toHtml(text), [text]);
  return <div className={cx("md", className)} onClick={onRichClick} dangerouslySetInnerHTML={{ __html: html }} />;
});

// ---------- what a model puts between its words ----------
type Piece = { kind: "words" | "question" | "card"; text: string; closed: boolean };
/** Cuts an answer into words and the blocks that are drawn in another way. */
export function pieces(text: string): Piece[] {
  const out: Piece[] = [], mark = /```vvvion-(question|card)[^\n]*\n/g;
  let at = 0;
  for (let found = mark.exec(text); found; found = mark.exec(text)) {
    if (found.index > at) out.push({ kind: "words", text: text.slice(at, found.index), closed: true });
    const from = found.index + found[0].length, end = text.indexOf("\n```", from - 1);
    out.push({ kind: found[1] as "question" | "card", text: end < 0 ? text.slice(from) : text.slice(from, end), closed: end >= 0 });
    at = end < 0 ? text.length : end + 4;
    mark.lastIndex = at;
  }
  if (at < text.length) out.push({ kind: "words", text: text.slice(at), closed: true });
  return out.filter((piece) => piece.kind !== "words" || piece.text.trim());
}
const CARD = { ALLOWED_TAGS: ["div", "section", "header", "footer", "h3", "h4", "p", "strong", "em", "small", "span", "ul", "ol", "li", "dl", "dt", "dd", "table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td", "br"], ALLOWED_ATTR: ["class"] };
const LOOKS = new Set(["summary", "grid", "metric", "label", "value", "badge", "accent", "muted", "positive", "warning"]);
export function InlineCard({ html, ready }: { html: string; ready: boolean }) {
  const body = useMemo(() => {
    if (!ready || html.length > 12_000) return null;
    const box = document.createElement("div");
    box.innerHTML = DOMPurify.sanitize(html, CARD);
    // Only the short vocabulary of the cards: other names would reach the styles of the program.
    for (const node of box.querySelectorAll("[class]")) { const names = [...node.classList].filter((name) => LOOKS.has(name)); if (names.length) node.setAttribute("class", names.map((name) => `ic-${name}`).join(" ")); else node.removeAttribute("class"); }
    return box.innerHTML;
  }, [html, ready]);
  return body ? <div className="ic glass" dangerouslySetInnerHTML={{ __html: body }} /> : <div className="ic glass row muted">{ready ? "Карточка недоступна" : <><span className="spinner" />Готовлю карточку…</>}</div>;
}

interface Step { title: string; note: string; kind: "single" | "multi" | "text"; options: { label: string; hint: string }[]; own: boolean; hint: string; most: number }
export function readQuestion(raw: string): Step[] | null {
  if (raw.length > 6000) return null;
  let body: { v?: number; steps?: Record<string, unknown>[] };
  try { body = JSON.parse(raw.replace(/,\s*([}\]])/g, "$1")); } catch { return null; }
  if (body?.v !== 1 || !Array.isArray(body.steps)) return null;
  const word = (value: unknown, most: number) => (typeof value === "string" ? value.trim().slice(0, most) : "");
  const steps = body.steps.flatMap((row): Step[] => {
    const kind = row.type === "multi" || row.type === "text" ? row.type : "single", title = word(row.title, 140);
    const options = kind === "text" || !Array.isArray(row.options) ? [] : (row.options as Record<string, unknown>[]).map((one) => ({ label: word(one?.label, 60), hint: word(one?.hint, 100) })).filter((one) => one.label).slice(0, 8);
    if (!title || (kind !== "text" && options.length < 2)) return [];
    return [{ title, note: word(row.subtitle, 140), kind, options, own: kind === "text" || row.allowCustom === true, hint: word(row.customPlaceholder, 60), most: kind === "multi" ? Math.max(1, Math.min(options.length, Number(row.max) || options.length)) : 1 }];
  }).slice(0, 4);
  return steps.length ? steps : null;
}
export function answerOf(steps: Step[], picked: string[][], own: string[]): string {
  if (steps.length === 1 && picked[0]!.length === 1 && !own[0]!.trim()) return picked[0]![0]!;
  return steps.map((step, at) => { const parts = [...picked[at]!, ...(own[at]!.trim() ? [`своё: «${own[at]!.trim().slice(0, 300)}»`] : [])]; return `• ${step.title} — ${parts.length ? parts.join("; ") : "пропущено"}`; }).join("\n");
}
export function QuestionCard({ raw, closed, active, onAnswer }: { raw: string; closed: boolean; active: boolean; onAnswer: (text: string) => void }) {
  const steps = useMemo(() => (closed ? readQuestion(raw) : null), [raw, closed]);
  const [picked, setPicked] = useState<string[][]>([]), [own, setOwn] = useState<string[]>([]);
  if (!steps) return closed ? null : <div className="ic glass row muted"><span className="spinner" />Готовлю вопрос…</div>;
  const chosen = (at: number) => picked[at] ?? [], mine = (at: number) => own[at] ?? "", quick = steps.length === 1 && steps[0]!.kind === "single" && !steps[0]!.own;
  const choose = (at: number, label: string) => {
    const step = steps[at]!, now = chosen(at), next = step.kind === "multi" ? (now.includes(label) ? now.filter((one) => one !== label) : [...now, label].slice(-step.most)) : now.includes(label) ? [] : [label];
    if (quick && next.length) { onAnswer(label); return; }
    setPicked(steps.map((_, index) => (index === at ? next : chosen(index))));
  };
  return (
    <div className={cx("ask glass", !active && "done")}>
      {steps.map((step, at) => (
        <fieldset key={step.title} disabled={!active}>
          <legend>{step.title}</legend>{step.note && <p className="muted">{step.note}</p>}
          {step.options.length > 0 && <div className="ask-options">{step.options.map((one) => <button type="button" key={one.label} aria-pressed={chosen(at).includes(one.label)} onClick={() => choose(at, one.label)}><span><b>{one.label}</b>{one.hint && <small>{one.hint}</small>}</span><Icon name={chosen(at).includes(one.label) ? "check_circle" : step.kind === "multi" ? "add_circle" : "radio_button_unchecked"} size={20} /></button>)}</div>}
          {step.own && active && <Field placeholder={step.hint || "Свой ответ"} value={mine(at)} maxLength={300} onChange={(event) => setOwn(steps.map((_, index) => (index === at ? event.target.value : mine(index))))} />}
        </fieldset>
      ))}
      {active && !quick && <Button look="main" disabled={!steps.some((_, at) => chosen(at).length || mine(at).trim())} onClick={() => onAnswer(answerOf(steps, steps.map((_, at) => chosen(at)), steps.map((_, at) => mine(at))))}>Ответить</Button>}
    </div>
  );
}

/** A page made by a model or lying on the disk. It runs in a frame with no way to the account or to the program. */
export function PageFrame({ html, title }: { html: string; title: string }) {
  const [src, setSrc] = useState(""), [problem, setProblem] = useState("");
  useEffect(() => { let on = true; void invoke<string>("wire_page", { html }).then((path) => { if (on) setSrc(media(path)); }).catch((error) => { if (on) setProblem(words(error)); }); return () => { on = false; }; }, [html]);
  return problem ? <p className="muted">{problem}</p> : src ? <iframe className="page-frame" src={src} title={title} sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerPolicy="no-referrer" /> : <div className="page-frame" />;
}
export const asPage = (html: string, kind = "html") => kind === "svg" || /^\s*<svg/i.test(html) ? `<!doctype html><meta charset=utf-8><style>html,body{margin:0;height:100%;background:#fff}body{display:grid;place-items:center;padding:16px;box-sizing:border-box}svg{max-width:100%;max-height:100%}</style>${html}` : /<html[\s>]|<!doctype/i.test(html) ? html : `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1">${html}`;
