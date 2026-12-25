const UNITS = ["Б", "КБ", "МБ", "ГБ", "ТБ"];

export function bytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  if (n < 1024) return `${n} Б`;
  let v = n;
  let i = 0;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${UNITS[i]}`;
}

export const speed = (bps: number) => `${bytes(Number.isFinite(bps) ? Math.max(0, bps) : 0)}/с`;

export function eta(secs: number | null | undefined): string {
  if (secs == null || !Number.isFinite(secs)) return "∞";
  if (secs < 60) return `${Math.max(1, Math.round(secs))} с`;
  const m = Math.floor(secs / 60);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} ч ${m % 60} мин`;
  return `${Math.floor(h / 24)} дн`;
}

export function date(ts: number | null | undefined): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

export const STATUS_LABEL: Record<string, string> = {
  metadata: "Получение метаданных",
  queued: "Ожидание",
  downloading: "Загрузка",
  checking: "Проверка",
  seeding: "Раздача",
  paused: "Приостановлено",
  completed: "Завершено",
  error: "Ошибка",
};

/** «только что», «25 мин назад», «сегодня в 14:05», «24.12 в 09:00». */
export function ago(seconds: number, now = Date.now()): string {
  const minutes = Math.floor((now / 1000 - seconds) / 60);
  if (minutes < 1) return "только что";
  if (minutes < 60) return `${minutes} мин назад`;
  const at = new Date(seconds * 1000), time = at.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  return `${day(seconds, now) === "Сегодня" ? "сегодня" : at.toLocaleDateString("ru", { day: "2-digit", month: "2-digit" })} в ${time}`;
}

/** The heading a file belongs under. */
export function day(seconds: number, now = Date.now()): string {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const at = seconds * 1000;
  if (at >= start.getTime()) return "Сегодня";
  start.setDate(start.getDate() - 1);
  if (at >= start.getTime()) return "Вчера";
  return new Date(at).toLocaleDateString("ru", { day: "numeric", month: "long", year: "numeric" });
}
