import { base64, post, uid, WireError } from "./wire";

const PAUSES = [1500, 3000, 6000, 12000];
/** Repeats a step that the network interrupted. A refusal by the server is final. */
export async function patiently<T>(step: () => Promise<T>, onWait?: () => void): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await step(); } catch (error) {
      if (!(error instanceof WireError) || !error.offline || attempt === PAUSES.length) throw error;
      onWait?.();
      await new Promise((done) => setTimeout(done, PAUSES[attempt]));
    }
  }
}
export const MOST_FILE = 200 * 1024 * 1024;
/** Sends a file in pieces that grow on a good connection and shrink on a bad one. The answer is its id; "finish" makes it whole. */
export async function upload(file: File, place: Record<string, unknown>, onPart: (part: number) => void, stopped: () => boolean = () => false): Promise<string> {
  if (!file.size) throw new WireError(400, "Файл пустой");
  if (file.size > MOST_FILE) throw new WireError(413, "Файл больше 200 МБ");
  const { id } = await patiently(() => post<{ id: string }>("/circle/upload", { ...place, op: "start", name: file.name, mime: file.type || "application/octet-stream", size: file.size }));
  let sent = 0, index = 0, piece = 192 * 1024;
  while (sent < file.size) {
    if (stopped()) throw new WireError(400, "Отправка отменена");
    const bytes = file.slice(sent, sent + piece), data = await base64(bytes), began = Date.now();
    let slow = false;
    await patiently(() => post("/circle/upload", { op: "chunk", id, index, data }, undefined, 90), () => { slow = true; });
    sent += bytes.size; index++;
    onPart(sent / file.size);
    const took = Date.now() - began;
    piece = slow || took > 8000 ? Math.max(64 * 1024, piece / 2) : took < 2000 ? Math.min(1_500_000, piece * 2) : piece;
  }
  return id;
}

/** Files from the clipboard or from a drop. */
export const filesOf = (data: DataTransfer | null): File[] => (data ? [...data.files] : []);

/** A recording from the microphone. The answer of stop() is null when nothing was said. */
export async function record(video = false): Promise<{ stream: MediaStream; stop: (keep: boolean) => Promise<File | null> }> {
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia(video ? { audio: true, video: { width: 480, height: 480, facingMode: "user" } } : { audio: true }); }
  catch { throw new Error(video ? "Нет доступа к камере или микрофону. Разрешите их в настройках системы" : "Нет доступа к микрофону. Разрешите его в настройках системы"); }
  const kinds = video ? ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"] : ["audio/mp4", "audio/webm;codecs=opus", "audio/ogg;codecs=opus"];
  const mime = kinds.find((kind) => MediaRecorder.isTypeSupported(kind));
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime, ...(video ? { videoBitsPerSecond: 1_200_000 } : {}) } : undefined), parts: Blob[] = [];
  recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
  recorder.start(400);
  return {
    stream,
    stop: (keep) => new Promise((done) => {
      recorder.onstop = () => {
        for (const track of stream.getTracks()) track.stop();
        const type = (recorder.mimeType || (video ? "video/webm" : "audio/webm")).split(";")[0]!, ext = type.endsWith("mp4") ? (video ? "mp4" : "m4a") : type.endsWith("ogg") ? "ogg" : "webm";
        done(keep && parts.length ? new File(parts, `${video ? "round" : "voice"}-${uid().slice(0, 8)}.${ext}`, { type }) : null);
      };
      if (recorder.state === "inactive") recorder.onstop(new Event("stop")); else recorder.stop();
    }),
  };
}
