import { useEffect, useState } from "react";
import { api, on, type UpdateInfo, type UpdateProgress } from "./api";

export type ReadyUpdate = Pick<UpdateInfo, "version" | "notes">;

export function useUpdateStatus() {
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [ready, setReady] = useState<ReadyUpdate | null>(null);

  useEffect(() => {
    let active = true;
    let sawProgress = false;
    let sawReady = false;
    const listeners = [
      on<UpdateProgress | null>("update-progress", (value) => {
        sawProgress = true;
        if (active) setProgress(value);
      }),
      on<ReadyUpdate>("update-ready", (value) => {
        sawReady = true;
        if (active) setReady(value);
      }),
    ];
    void Promise.all(listeners).then(async () => {
      if (!active) return;
      const [current, waiting] = await Promise.all([api.updateProgress(), api.updateReady()]);
      if (!active) return;
      if (!sawProgress) setProgress(current);
      if (!sawReady) setReady(waiting);
    }).catch(() => {});
    return () => {
      active = false;
      for (const listener of listeners) void listener.then((stop) => stop()).catch(() => {});
    };
  }, []);

  return { progress, ready };
}

export function updatePercent(progress: UpdateProgress) {
  return progress.total && progress.total > 0
    ? Math.min(100, Math.floor((100 * progress.downloaded) / progress.total))
    : undefined;
}

const decimal = new Intl.NumberFormat("ru", { maximumFractionDigits: 1 });

export function updateBytes(bytes: number) {
  return bytes >= 1024 * 1024
    ? `${decimal.format(bytes / (1024 * 1024))} МиБ`
    : `${decimal.format(bytes / 1024)} КиБ`;
}

export function updateLabel(progress: UpdateProgress) {
  switch (progress.phase) {
    case "verifying": return "Проверяем подпись";
    case "failed": return "Ошибка загрузки обновления";
    default: {
      const percent = updatePercent(progress);
      return percent === undefined ? "Скачиваем обновление" : `Скачиваем обновление · ${percent}%`;
    }
  }
}
