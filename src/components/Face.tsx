import { useState } from "react";

const SITE = "https://vvvion.space";

/** The picture of a person, or the first letter of the name. */
export function Face({ name, image, size }: { name: string; image: string | null; size: number }) {
  const [broken, setBroken] = useState("");
  const src = image?.startsWith("/api/avatar/") && image !== broken ? SITE + image : null;
  return (
    <span className="face" style={{ width: size, height: size, fontSize: size * 0.44 }} aria-hidden="true">
      {src ? <img src={src} alt="" width={size} height={size} onError={() => setBroken(image!)} /> : (name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}
