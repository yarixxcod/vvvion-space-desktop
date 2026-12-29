import { useEffect, useState } from "react";
import { LINUX } from "../platform";
import { fileIcon } from "./ai";
import { Bones, Button, copy, Empty, fail, Sheet, size, Sound, toast, Viewer } from "./kit";
import { asPage, Markdown, PageFrame } from "./rich";
import { media, save } from "./wire";

export interface OpenFile { url: string; name: string; mime: string; size: number }
const TEXT = /\.(txt|md|log|conf|cfg|ini|env|sh|bat|ps1|py|js|mjs|cjs|jsx|ts|tsx|json|ya?ml|toml|xml|css|scss|sql|go|rs|java|kt|kts|swift|c|h|cpp|cs|php|rb|lua|gradle|csv|srt|vtt)$/i;
/** A file of any section: what the program can show is shown, the rest is saved with one key. */
export function FileView({ file, onClose }: { file: OpenFile; onClose: () => void }) {
  const mime = file.mime ?? "", ext = file.name.split(".").pop()?.toLowerCase() ?? "", picture = mime.startsWith("image/") || /^(png|jpe?g|webp|gif|avif|svg)$/.test(ext), film = mime.startsWith("video/") || /^(mp4|webm|mov)$/.test(ext), sound = mime.startsWith("audio/") || /^(mp3|m4a|ogg|opus|wav|flac)$/.test(ext), page = /^html?$/.test(ext), pdf = ext === "pdf" || mime === "application/pdf", text = page || TEXT.test(file.name) || mime.startsWith("text/");
  const [body, setBody] = useState<string | null>(null), [problem, setProblem] = useState(""), [ready, setReady] = useState(false);
  useEffect(() => {
    if (picture || film || sound || (!text && !(pdf && !LINUX))) return;
    let on = true;
    void fetch(media(file.url)).then(async (answer) => { if (!answer.ok) throw new Error(); const blob = await answer.blob(); if (!on) return; if (text) setBody(await blob.slice(0, 2_000_000).text()); else if (blob.type.startsWith("application/pdf")) setReady(true); else throw new Error(); }).catch(() => { if (on) setProblem("Файл не открылся"); });
    return () => { on = false; };
  }, [file, picture, film, sound, text, pdf]);
  if (picture || film) return <Viewer items={[{ url: file.url, name: file.name, kind: film ? "video" : "image" }]} start={0} onClose={onClose} />;
  const get = () => void save(file.url, file.name).then(() => toast("Скачиваю в папку загрузок")).catch(fail);
  return <Sheet wide={!sound} className={text || (pdf && !LINUX) ? "full-sheet" : ""} title={file.name} onClose={onClose} foot={<>{body !== null && <Button icon="content_copy" onClick={() => copy(body)}>Скопировать текст</Button>}<Button look="main" icon="download" onClick={get}>Скачать</Button></>}>
    {sound ? <Sound url={file.url} name={file.name} note={file.size ? size(file.size) : ""} /> : problem ? <Empty icon="error" title={problem} text="Скачайте его и откройте в другой программе." /> : text ? body === null ? <Bones rows={5} tall={30} /> : page ? <PageFrame title={file.name} html={asPage(body)} /> : ext === "md" ? <Markdown text={body} /> : <pre className="raw">{body}</pre> : pdf && !LINUX ? ready ? <iframe className="page-frame" src={media(file.url)} title={file.name} /> : <Bones rows={3} tall={120} /> : <Empty icon={fileIcon(mime, file.name)} title={file.name} text={`${file.size ? `${size(file.size)}. ` : ""}Такой файл открывает другая программа. Скачайте его, и он появится в разделе «Загрузки».`} />}
  </Sheet>;
}
