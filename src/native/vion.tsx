import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { FACE_COLORS, FACE_VARIANTS, isFaceVariant, ModelFace, type FaceMood, type FaceVariant } from "./face-model";
import { FaceStage } from "./face-stage";
import { Button, count, fail, Field, grouped, Icon, Key, Line, Sheet, Switch, toast, Trouble, vubles } from "./kit";
import { FoodBuy } from "./money";
import { foodOf, type FoodId } from "./pet-core";
import type { Go } from "./route";
import { post, useLoad } from "./wire";
import "./pet-home.css";

export interface FoodRow { id: FoodId; price: number | null; joy: number; count: number }
interface Gift { day: number; vubli: number; premiumDays: number; badge: string | null }
export interface Pet {
  face: string; name: string; joy: number; mood: string; good: number; full: boolean; favorite: string; foods: FoodRow[]; strokes: number; treat: FoodId | null; caredToday: boolean;
  path: { day: number; days: number; rests: number; best: number; marks: (Gift & { done: boolean })[] }; remind: boolean; verified: boolean; balance: number; gained?: number; gifts?: Gift[];
}
export const FoodArt = ({ id }: { id: string }) => <img src={`/food/${id}.webp`} alt="" draggable={false} />;
const rest = (ms: number) => new Promise((done) => setTimeout(done, ms));
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The home of the vion: it is fed from the tray, stroked by the mouse and shows how it feels. */
export function VionSection({ go }: { go: Go }) {
  const load = useLoad<Pet>("/pet", 120_000), pet = load.data;
  const [mood, setMood] = useState<FaceMood | null>(null), [chew, setChew] = useState(false), [want, setWant] = useState(false), [plus, setPlus] = useState<{ sum: number; at: number } | null>(null), [gift, setGift] = useState<Gift | null>(null), [pick, setPick] = useState<FoodId | null>(null), [way, setWay] = useState(false), [faces, setFaces] = useState(false), [held, setHeld] = useState<FoodId | null>(null);
  const stage = useRef<HTMLDivElement>(null), actor = useRef<HTMLDivElement>(null), ghost = useRef<HTMLDivElement>(null), busy = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const face: FaceVariant = pet && isFaceVariant(pet.face) ? pet.face : "pebble", [light, , shade] = FACE_COLORS[face], shown = mood ?? (pet?.mood === "sad" ? "oops" : "idle");
  const glad = async (ms: number) => { setMood("happy"); await rest(ms); if (alive.current) setMood(null); };
  const mouth = () => { const box = actor.current?.getBoundingClientRect(); return box ? { x: box.left + box.width / 2, y: box.top + box.height * 0.625 } : { x: innerWidth / 2, y: innerHeight / 2 }; };
  async function fly(id: FoodId, from: { x: number; y: number }) {
    const node = document.createElement("img");
    node.src = `/food/${id}.webp`; node.className = "ph-fly"; node.alt = "";
    document.body.append(node);
    const to = mouth(), top = Math.min(from.y, to.y) - 90;
    try {
      await node.animate([
        { left: `${from.x}px`, top: `${from.y}px`, transform: "scale(.7)", easing: "cubic-bezier(.2,.7,.4,1)" },
        { left: `${(from.x + to.x) / 2}px`, top: `${top}px`, transform: "scale(1.15) rotate(-14deg)", offset: 0.55, easing: "cubic-bezier(.5,0,.8,.5)" },
        { left: `${to.x}px`, top: `${to.y}px`, transform: "scale(.85) rotate(6deg)" },
      ], { duration: 520, fill: "forwards" }).finished;
      setWant(false); setChew(true);
      // Three bites: each takes a part away and throws a few crumbs.
      for (const [size, cut] of [[0.72, 30], [0.5, 55], [0, 100]] as const) {
        for (let at = 0; at < 6; at++) {
          const crumb = document.createElement("span"), angle = Math.PI * (0.1 + at * 0.16);
          crumb.className = "ph-crumb"; crumb.style.background = at % 2 ? "#ffd9a0" : light; crumb.style.left = `${to.x}px`; crumb.style.top = `${to.y}px`;
          document.body.append(crumb);
          void crumb.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${Math.cos(angle) * (30 + at * 9)}px, ${Math.sin(angle) * 34 + 40}px) rotate(220deg)`, opacity: 0 }], { duration: 620, easing: "ease-out" }).finished.then(() => crumb.remove(), () => crumb.remove());
        }
        await node.animate([{ transform: `scale(${size})`, clipPath: `inset(${cut * 0.3}% ${cut * 0.45}% 0 0)`, opacity: size ? 1 : 0 }], { duration: 150, fill: "forwards" }).finished;
        await rest(110);
      }
    } catch { /* the section was left in the middle of a meal */ } finally { node.remove(); }
  }
  async function feed(id: FoodId, from: { x: number; y: number }) {
    const food = pet?.foods.find((item) => item.id === id);
    if (!pet || !food || busy.current) return;
    if (!food.count) { setPick(id); return; }
    if (pet.full) { toast("Он сыт и доволен. Приходите попозже"); void glad(1200); return; }
    busy.current = true;
    const show = calm() ? Promise.resolve() : (setWant(true), fly(id, from));
    try {
      const [next] = await Promise.all([post<Pet>("/pet", { action: "feed", food: id }), show]);
      if (!alive.current) return;
      setChew(false); setWant(false); load.set(next);
      if (next.gained) setPlus({ sum: next.gained, at: Date.now() });
      const first = next.gifts?.[0];
      await glad(first ? 700 : 1300);
      if (first) setGift(first);
    } catch (error) { await show.catch(() => undefined); setChew(false); setWant(false); fail(error); void load.reload(); } finally { busy.current = false; }
  }
  async function act(body: Record<string, unknown>, quiet = false) {
    if (busy.current) return;
    busy.current = true;
    try { const next = await post<Pet>("/pet", body); if (alive.current) { load.set(next); if (next.gained) setPlus({ sum: next.gained, at: Date.now() }); if (next.gifts?.[0]) setGift(next.gifts[0]); } } catch (error) { if (!quiet) fail(error); } finally { busy.current = false; }
  }
  const stroke = () => { if (!pet || busy.current) return; void glad(1600); if (pet.strokes && !pet.full) void act({ action: "stroke" }, true); };

  const grip = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const turn = (x: number, y: number, slow: boolean) => {
    const node = stage.current;
    if (!node) return;
    node.style.setProperty("--rx", String(Math.max(-34, Math.min(34, x)))); node.style.setProperty("--ry", String(Math.max(-16, Math.min(16, y))));
    const body = node.querySelector<HTMLElement>(".fs-body");
    if (body) body.style.transition = slow ? "transform .7s cubic-bezier(.2,1.4,.4,1)" : "none";
  };
  const down = (event: PointerEvent) => { grip.current = { x: event.clientX, y: event.clientY, moved: false }; event.currentTarget.setPointerCapture(event.pointerId); };
  const move = (event: PointerEvent) => { const from = grip.current; if (!from) return; const x = event.clientX - from.x, y = event.clientY - from.y; if (Math.hypot(x, y) > 8) from.moved = true; turn(x / 5, y / 9, false); };
  const up = () => { if (grip.current && !grip.current.moved) stroke(); grip.current = null; turn(0, 0, true); };
  const carry = useRef<{ id: FoodId; x: number; y: number; up: boolean } | null>(null), skip = useRef(false);
  const place = (x: number, y: number) => { if (ghost.current) { ghost.current.style.left = `${x}px`; ghost.current.style.top = `${y}px`; } };
  const lead = (event: PointerEvent) => {
    const now = carry.current;
    if (!now) return;
    if (!now.up && Math.hypot(event.clientX - now.x, event.clientY - now.y) > 10) { now.up = true; event.currentTarget.setPointerCapture(event.pointerId); setHeld(now.id); setWant(true); }
    if (now.up) { place(event.clientX, event.clientY); requestAnimationFrame(() => place(event.clientX, event.clientY)); const to = mouth(); turn((event.clientX - to.x) / 7, (event.clientY - to.y) / 14, false); }
  };
  const drop = (event: PointerEvent, cancelled = false) => {
    const now = carry.current;
    carry.current = null;
    if (!now?.up) return;
    skip.current = true; setHeld(null); setWant(false); turn(0, 0, true);
    const tray = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!cancelled && tray && event.clientY < tray.top - 10) void feed(now.id, { x: event.clientX, y: event.clientY });
  };
  if (!pet) return load.error ? <div className="page"><Trouble error={load.error} retry={() => void load.reload()} onLogin={() => go({ at: "login" })} /></div> : <div className="fs ph vion"><div className="grid-center"><span className="spinner" /></div></div>;
  const name = pet.name || "Вион", chosen = pet.foods.find((food) => food.id === pick && food.price !== null), tray = [...pet.foods.filter((food) => food.count > 0), ...pet.foods.filter((food) => !food.count && food.price !== null)];
  const hint = pet.caredToday ? `День ${pet.path.day} засчитан. До завтра!` : pet.joy >= pet.good ? "Угостите его чем-нибудь, и день засчитан" : `До хорошего дня ещё ${Math.ceil(pet.good - pet.joy)} радости`;
  return (
    <>
      <div ref={stage} className="fs ph vion" data-mood={shown} data-chew={chew} data-want={want} style={{ "--fs-light": light, "--fs-shade": shade } as CSSProperties}>
        <div className="ph-head">
          <div className="ph-line"><button type="button" className="ph-name" onClick={() => setWay(true)}>{name}</button><button type="button" className="ph-way" onClick={() => setWay(true)}><Icon name="auto_awesome" size={18} />День {pet.path.day} из {pet.path.days}</button></div>
          <div><div className="ph-sum"><span><Icon name="favorite" size={17} />Радость</span><b>{Math.round(pet.joy)}</b></div><div className="ph-joy" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pet.joy)} aria-label="Радость"><i style={{ width: `${pet.joy}%` }} /><b style={{ left: `${pet.good}%` }} /></div><p className="ph-hint" aria-live="polite">{hint}</p></div>
        </div>
        <div className="fs-room" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
          <div className="fs-floor" />
          <div ref={actor} className="fs-actor">
            <div className="fs-mirror"><ModelFace name="" variant={face} mood={chew ? "talk" : shown} size={300} /></div><div className="fs-shadow" />
            <div className="fs-body"><div className="fs-move"><ModelFace name={name} variant={face} mood={chew || want ? "talk" : shown} size={300} /></div><div className="fs-shine" /></div>
            {shown === "happy" && Array.from({ length: 10 }, (_, at) => <i key={at} className="fs-bit" style={{ left: "48%", top: "34%", animationDelay: `${(at % 5) * 0.12}s`, "--fs-bit": at % 2 ? light : "#fff", "--bx": `${Math.cos(at * 0.63) * 11}rem`, "--by": `${-Math.abs(Math.sin(at * 0.63 + 0.4)) * 9 - 2}rem` } as CSSProperties} />)}
            {plus && <span key={plus.at} className="ph-plus" onAnimationEnd={() => setPlus(null)}>+{plus.sum}</span>}
          </div>
        </div>
        <div className="ph-tray">
          {pet.treat && <button type="button" className="ph-food" data-treat="true" onClick={() => void act({ action: "treat" })}><FoodArt id={pet.treat} /><span><b>Подарок</b></span></button>}
          {tray.map((food) => (
            <button key={food.id} type="button" className="ph-food" data-none={!food.count} aria-label={`${foodOf(food.id)?.title.ru ?? food.id}: ${food.count}`} title={foodOf(food.id)?.title.ru}
              onPointerDown={(event) => { skip.current = false; if (food.count && !busy.current) carry.current = { id: food.id, x: event.clientX, y: event.clientY, up: false }; }} onPointerMove={lead} onPointerUp={(event) => drop(event)} onPointerCancel={(event) => drop(event, true)}
              onClick={(event) => { if (skip.current) { skip.current = false; return; } const box = event.currentTarget.getBoundingClientRect(); void feed(food.id, { x: box.left + box.width / 2, y: box.top + 34 }); }}>
              <FoodArt id={food.id} />{pet.favorite === food.id && <span className="ph-love"><Icon name="favorite" size={15} /></span>}{food.count ? <><span className="ph-count">{food.count}</span><span>+{food.joy}</span></> : <span>{grouped(food.price ?? 0)} вуб.</span>}
            </button>))}
        </div>
        <div className="ph-foot"><button type="button" onClick={() => go({ at: "shop", sub: "food" })}><Icon name="shopping_bag" size={20} />Еда</button><button type="button" onClick={() => setFaces(true)}><Icon name="mood" size={20} />{FACE_VARIANTS.find((item) => item.id === face)?.label.ru}</button></div>
        {held && <div ref={ghost} className="ph-fly"><FoodArt id={held} /></div>}
        {gift && <div className="ph-gift"><div role="alertdialog" aria-label="Награда"><ModelFace name="" variant={face} mood="happy" size={96} /><h2>{count(gift.day, "день", "дня", "дней")} заботы</h2><p>{gift.premiumDays ? `Premium на ${count(gift.premiumDays, "день", "дня", "дней")} уже включён.` : `В кошелёк пришло ${vubles(gift.vubli)}.`}{gift.badge ? " Бейдж появился в вашем профиле." : ""}</p><Button look="main" className="full" onClick={() => setGift(null)}>Отлично</Button></div></div>}
      </div>
      {way && <Way pet={pet} onClose={() => setWay(false)} act={(body) => void act(body)} />}
      {chosen && <FoodBuy food={chosen} favorite={pet.favorite === chosen.id} balance={pet.balance} onClose={() => setPick(null)} onTopup={() => go({ at: "bank", sub: "topup" })} onBought={() => { setPick(null); void load.reload(); }} />}
      {faces && <FaceStage face={face} chosen={face} onClose={() => setFaces(false)} onChoose={(next) => { load.set((now) => ({ ...now, face: next })); void post("/ai/settings", { action: "save", face: next }).then(() => load.reload()).catch(fail); }} />}
    </>
  );
}
function Way({ pet, onClose, act }: { pet: Pet; onClose: () => void; act: (body: Record<string, unknown>) => void }) {
  const [name, setName] = useState(pet.name);
  return (
    <Sheet title="Дни заботы" onClose={onClose}>
      <p className="muted">Покормите виона и доведите радость до {pet.good}: день засчитан. Пропуски прощаются, пока есть дни отдыха. Сейчас их {pet.path.rests}.</p>
      <div className="meter"><i style={{ width: `${(pet.path.day / pet.path.days) * 100}%` }} /></div>
      <div className="lines">{pet.path.marks.map((mark) => <Line key={mark.day} lead={<span className={mark.done ? "way-day done" : "way-day"}>{mark.done ? <Icon name="check" size={20} /> : mark.day}</span>} title={mark.premiumDays ? `Premium на ${count(mark.premiumDays, "день", "дня", "дней")}` : vubles(mark.vubli)} note={mark.badge ? `и бейдж «${mark.badge === "pet-week" ? "Заботливый друг" : "Лучший друг виона"}»` : undefined} trail={<small className="muted">день {mark.day}</small>} />)}</div>
      <p className="muted small">{pet.verified ? "Premium за заботу даётся раз в три месяца, в остальные круги вместо него 300 вублей." : "Чтобы получить Premium, а не 300 вублей, подтвердите почту в профиле."}</p>
      <Field label="Имя" value={name} maxLength={16} placeholder="Дайте ему имя" onChange={(event) => setName(event.target.value)} after={name.trim() !== pet.name ? <Key icon="check" label="Сохранить имя" onClick={() => act({ action: "name", name: name.trim() })} /> : undefined} />
      <Line icon="notifications" title="Напоминать вечером" note="Если серия под угрозой" trail={<Switch on={pet.remind} label="Напоминать вечером" onChange={(on) => act({ action: "remind", on })} />} />
    </Sheet>
  );
}
