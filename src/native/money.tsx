import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, Bones, Button, Card, Chips, count, cx, day, Empty, fail, Field, grouped, Icon, Img, Line, Page, Sheet, Title, toast, Trouble, vubles, when, copy } from "./kit";
import { discountOf, foodCost, foodOf, type FoodId } from "./pet-core";
import { openLink } from "./rich";
import type { Go } from "./route";
import { get, post, q, uid, useLoad, WireError } from "./wire";

interface Pack { rub: number; vubli: number; bonusPct?: number; popular?: boolean }
interface Purse {
  balance: number; free?: number; number?: string; rate?: { baseVubPerRub?: number }; history: { id: string; kind: string; amount: number; at: string; title: string }[]; loan?: { principal: number; left: number; dueAt: number } | null; promo?: { code: string; amount: number; minRub: number } | null;
  topup?: { ready: boolean; presets: Pack[]; minRub: number; maxRub: number; tiers: { fromRub: number; vubPerRub: number }[]; rateVersion: string } | null; invite?: { code: string | null; earned: number; reward: number; people: { id: string; name: string | null; image: string | null }[] } | null;
}
interface Bill { id: string; rub: number; vubli?: { total: number }; urls?: { bot?: string; miniApp?: string; web?: string }; status: string }
type SheetName = "" | "topup" | "send" | "loan" | "code" | "invite";

export function BankSection({ go, open }: { go: Go; open?: string }) {
  const load = useLoad<Purse>("/bank", 60_000), purse = load.data, [sheet, setSheet] = useState<SheetName>((open as SheetName) ?? ""), [bill, setBill] = useState<Bill | null>(null), [busy, setBusy] = useState(false);
  useEffect(() => { if (open) setSheet(open as SheetName); }, [open]);
  useEffect(() => { const id = localStorage.getItem("vv.bill"); if (id) void get<Bill>(`/bank?topup=${q(id)}`).then((row) => { if (row.status === "pending") setBill(row); else localStorage.removeItem("vv.bill"); }).catch(() => {}); }, []);
  // The money comes from another place: the bill is asked about while it waits.
  useEffect(() => {
    if (!bill || bill.status !== "pending") return;
    const timer = setInterval(() => void get<Bill>(`/bank?topup=${q(bill.id)}`).then((row) => { if (row.status !== bill.status) { setBill({ ...row, urls: row.urls ?? bill.urls }); if (row.status === "paid") { localStorage.removeItem("vv.bill"); toast("Вубли зачислены"); void load.reload(); } } }).catch(() => {}), 4000);
    return () => clearInterval(timer);
  }, [bill, load]);
  const act = async <T,>(body: Record<string, unknown>, said?: string, key = uid()): Promise<T | null> => {
    if (busy) return null;
    setBusy(true);
    try { const answer = await post<T>("/bank", body, key); if (body.action !== "find" && body.action !== "owner") await load.reload(); if (said) toast(said); return answer; } catch (error) { fail(error); return null; } finally { setBusy(false); }
  };
  if (!purse) return <Page title="Кошелёк">{load.error ? <Trouble error={load.error} retry={() => void load.reload()} onLogin={() => go({ at: "login" })} /> : <Bones rows={4} tall={92} />}</Page>;
  const rate = purse.rate?.baseVubPerRub ?? 0;
  return (
    <Page title="Кошелёк">
      <section className="purse"><div className="purse-shine" /><div><small>На счету</small><strong>{grouped(purse.balance)}</strong><span>{rate ? `вублей, это около ${grouped(purse.balance / rate)} ₽` : "вублей"}</span></div><Icon name="toll" size={96} />
        <footer>{purse.number && <button type="button" onClick={() => copy(purse.number!, "Номер счёта скопирован")}>{purse.number}<Icon name="content_copy" size={16} /></button>}{purse.free !== undefined && purse.free < purse.balance && <small>Можно перевести {vubles(purse.free)}</small>}</footer></section>
      <div className="deeds">{([["topup", "add_card", "Пополнить"], ["send", "send_money", "Перевести"], ["code", "confirmation_number", "Промокод"], ["loan", "savings", purse.loan ? "Вернуть долг" : "Взять в долг"], ["invite", "group_add", "Пригласить"]] as const).map(([id, icon, label]) => <button type="button" key={id} className="glass" onClick={() => setSheet(id)}><Icon name={icon} size={25} />{label}</button>)}</div>
      {bill?.status === "pending" && <Card className="row"><span className="spinner" /><span className="grow"><b>Счёт на {grouped(bill.rub)} ₽ ждёт оплаты</b><br /><small className="muted">Как только деньги придут, вубли появятся здесь</small></span><Button look="main" onClick={() => openLink(bill.urls?.bot ?? bill.urls?.miniApp ?? bill.urls?.web ?? "")}>Оплатить</Button><Button look="plain" onClick={() => { localStorage.removeItem("vv.bill"); void act({ action: "topup-cancel", id: bill.id }); setBill(null); }}>Отменить</Button></Card>}
      {purse.loan && <Card className="lines"><Line icon="savings" title={`Долг ${vubles(purse.loan.left)}`} note={`Вернуть до ${day(purse.loan.dueAt)}`} trail={<Button className="small" onClick={() => setSheet("loan")}>Вернуть</Button>} /></Card>}
      {purse.promo && <Card className="lines"><Line icon="percent" title={`Промокод ${purse.promo.code}: +${purse.promo.amount}%`} note={purse.promo.minRub ? `К следующему пополнению от ${purse.promo.minRub} ₽` : "К следующему пополнению"} /></Card>}
      <Title>История</Title>
      {purse.history.length ? <Card className="lines">{purse.history.map((row) => <Line key={row.id} icon={row.kind === "out" ? "north_east" : "south_west"} title={row.title} note={when(row.at)} trail={<b className={row.kind === "out" ? "sum" : "sum in"}>{row.kind === "out" ? "−" : "+"}{grouped(Math.abs(row.amount))}</b>} />)}</Card> : <Empty icon="receipt_long" title="Операций пока нет" text="Здесь появятся пополнения, покупки и переводы." />}
      {sheet === "topup" && <TopUp purse={purse} busy={busy} onClose={() => setSheet("")} onPay={async (rub, order) => { const row = await act<Bill>({ action: "topup", rub, order, rateVersion: purse.topup?.rateVersion }, undefined, order); if (row) { setBill(row); localStorage.setItem("vv.bill", row.id); setSheet(""); const link = row.urls?.bot ?? row.urls?.miniApp ?? row.urls?.web; if (link) openLink(link); } }} />}
      {sheet === "send" && <Send free={purse.free ?? purse.balance} busy={busy} act={act} onClose={() => setSheet("")} />}
      {sheet === "loan" && <Loan purse={purse} busy={busy} act={act} onClose={() => setSheet("")} />}
      {sheet === "code" && <Code busy={busy} act={act} onClose={() => setSheet("")} />}
      {sheet === "invite" && <Sheet title="Пригласить друзей" onClose={() => setSheet("")}><p className="muted">Друг вводит ваш код в первые двое суток, и вы получаете {vubles(purse.invite?.reward ?? 0)}.{purse.invite?.earned ? ` Уже заработано ${vubles(purse.invite.earned)}.` : ""}</p>{purse.invite?.code && <div className="row"><strong className="code-big grow">{purse.invite.code}</strong><Button look="main" icon="content_copy" onClick={() => copy(`Заходи в VVVion Space: https://vvvion.space. Мой код приглашения: ${purse.invite!.code}`, "Приглашение скопировано")}>Скопировать приглашение</Button></div>}<div className="lines">{purse.invite?.people?.map((one) => <Line key={one.id} lead={<Avatar name={one.name ?? "?"} image={one.image} size={38} />} title={one.name ?? "Участник"} />)}</div></Sheet>}
    </Page>
  );
}
type Act = <T,>(body: Record<string, unknown>, said?: string, key?: string) => Promise<T | null>;
function TopUp({ purse, busy, onClose, onPay }: { purse: Purse; busy: boolean; onClose: () => void; onPay: (rub: number, order: string) => void }) {
  const top = purse.topup, [rub, setRub] = useState(String(top?.presets.find((one) => one.popular)?.rub ?? top?.presets[0]?.rub ?? 100)), order = useMemo(() => uid(), [rub]), sum = Math.floor(Number(rub) || 0); // eslint-disable-line react-hooks/exhaustive-deps
  if (!top?.ready) return <Sheet title="Пополнение" onClose={onClose}><p className="muted">Оплата сейчас не работает. Попробуйте позже.</p></Sheet>;
  const base = Math.floor(sum * (top.tiers.filter((tier) => sum >= tier.fromRub).sort((a, b) => b.fromRub - a.fromRub)[0]?.vubPerRub ?? 0)), extra = purse.promo && sum >= purse.promo.minRub ? Math.floor((base * purse.promo.amount) / 100) : 0, fine = sum >= top.minRub && sum <= top.maxRub;
  return <Sheet title="Пополнить" onClose={onClose} foot={<Button look="main" className="full" busy={busy} disabled={!fine} onClick={() => onPay(sum, order)}>Оплатить {grouped(sum)} ₽</Button>}>
    <div className="packs">{top.presets.map((one) => <button type="button" key={one.rub} className="glass" aria-pressed={one.rub === sum} onClick={() => setRub(String(one.rub))}><b>{grouped(one.vubli)}</b><small>вублей</small><span>{grouped(one.rub)} ₽</span>{one.bonusPct ? <i className="tag ok">+{Math.round(one.bonusPct)}%</i> : null}</button>)}</div>
    <Field label="Своя сумма, ₽" inputMode="numeric" value={rub} onChange={(event) => setRub(event.target.value.replace(/\D/g, "").slice(0, 6))} hint={fine ? `Придёт ${vubles(base + extra)}${extra ? `, из них ${grouped(extra)} по промокоду` : ""}` : `От ${top.minRub} до ${grouped(top.maxRub)} ₽`} />
  </Sheet>;
}
interface Person { id: string; name: string | null; image?: string | null; handle?: string | null }
function Send({ free, busy, act, onClose }: { free: number; busy: boolean; act: Act; onClose: () => void }) {
  const [find, setFind] = useState(""), [people, setPeople] = useState<Person[] | null>(null), [who, setWho] = useState<Person | null>(null), [sum, setSum] = useState(""), [note, setNote] = useState(""), key = useRef(uid()), amount = Number(sum) || 0;
  useEffect(() => {
    setPeople(null);
    const text = find.trim(), digits = text.replace(/\D/g, "");
    if (text.length < 2) return;
    let on = true;
    const number = /^[\d ]+$/.test(text) && (digits.length === 8 || digits.length === 16);
    const timer = setTimeout(() => void post<{ people?: Person[]; person?: Person | null }>("/bank", number ? { action: "owner", number: digits } : { action: "find", query: text }).then((row) => { if (on) setPeople(row.people ?? (row.person ? [row.person] : [])); }).catch(() => { if (on) setPeople([]); }), 300);
    return () => { on = false; clearTimeout(timer); };
  }, [find]);
  if (!who) return <Sheet title="Кому перевести" onClose={onClose}><Field icon="search" aria-label="Кому" placeholder="Имя, @юзернейм или номер кошелька" autoFocus value={find} maxLength={80} onChange={(event) => setFind(event.target.value)} /><div className="lines">{people?.map((one) => <Line key={one.id} lead={<Avatar name={one.name ?? "?"} image={one.image} size={40} />} title={one.name ?? "Участник"} note={one.handle ? `@${one.handle}` : undefined} onClick={() => setWho(one)} />)}{people?.length === 0 && <p className="muted pad">Никого не нашлось</p>}</div></Sheet>;
  return <Sheet title="Перевести" onClose={onClose} foot={<Button look="main" className="full" busy={busy} disabled={amount < 1 || amount > free} onClick={() => void act({ action: "send", toId: who.id, amount, note: note.trim() }, "Переведено", key.current).then((row) => { if (row) onClose(); })}>Перевести {amount ? vubles(amount) : ""}</Button>}>
    <Line lead={<Avatar name={who.name ?? "?"} image={who.image} size={42} />} title={who.name ?? "Участник"} trail={<Button look="plain" className="small" onClick={() => setWho(null)}>Другой</Button>} />
    <Field label="Сколько вублей" inputMode="numeric" autoFocus value={sum} onChange={(event) => setSum(event.target.value.replace(/\D/g, "").slice(0, 6))} hint={amount > free ? `Можно перевести не больше ${grouped(free)}` : `Доступно: ${grouped(free)}`} /><Field label="Сообщение" value={note} maxLength={120} placeholder="Необязательно" onChange={(event) => setNote(event.target.value)} />
  </Sheet>;
}
function Loan({ purse, busy, act, onClose }: { purse: Purse; busy: boolean; act: Act; onClose: () => void }) {
  const loan = purse.loan, [sum, setSum] = useState(""), amount = Number(sum) || 0, close = (row: unknown) => { if (row) onClose(); };
  if (!loan) return <Sheet title="Взять в долг" onClose={onClose}><p className="muted">Одолженные вубли тратятся на покупки внутри VVVion. Переводить их другим нельзя.</p><div className="row">{[500, 1000, 2000].map((one) => <Button key={one} className="grow" busy={busy} onClick={() => void act({ action: "loan", amount: one }, "Вубли в кошельке").then(close)}>{grouped(one)}</Button>)}</div></Sheet>;
  return <Sheet title="Вернуть долг" onClose={onClose} foot={<><Button busy={busy} disabled={amount < 1 || amount > Math.min(loan.left, purse.balance)} onClick={() => void act({ action: "repay", amount }, "Долг уменьшен").then(close)}>Вернуть часть</Button><Button look="main" busy={busy} disabled={purse.balance < loan.left} onClick={() => void act({ action: "settle" }, "Долг закрыт").then(close)}>Вернуть всё</Button></>}><p className="muted">Осталось вернуть {vubles(loan.left)} до {day(loan.dueAt)}.</p><Field label="Часть долга" inputMode="numeric" value={sum} onChange={(event) => setSum(event.target.value.replace(/\D/g, "").slice(0, 6))} /></Sheet>;
}
function Code({ busy, act, onClose }: { busy: boolean; act: Act; onClose: () => void }) {
  const [code, setCode] = useState("");
  return <Sheet title="Промокод" onClose={onClose} foot={<Button look="main" className="full" busy={busy} disabled={code.trim().length < 3} onClick={() => void act<{ text?: string }>({ action: "code", code: code.trim() }).then((row) => { if (row) { toast(row.text || "Промокод применён"); onClose(); } })}>Применить</Button>}><Field label="Код" value={code} maxLength={40} autoFocus onChange={(event) => setCode(event.target.value.toUpperCase())} /></Sheet>;
}

// ---------- the shop ----------
interface Ware { sku: string; title: string; price: number; section: string; note: string }
interface Shop { items: Ware[]; gifts?: Ware[]; wallet: { balance: number | null } | null; verified?: boolean; mine?: { premium?: string | null; vpn?: string | null; mega?: string | null } | null }
const SHELVES: Record<string, [string, string]> = { subs: ["Подписки и место", "workspace_premium"], subscription: ["Подписки", "workspace_premium"], plans: ["Подписки", "workspace_premium"], persona: ["Персонажи", "theater_comedy"], personas: ["Персонажи", "theater_comedy"], roles: ["Персонажи", "theater_comedy"], gift: ["Подарки", "redeem"], gifts: ["Подарки", "redeem"], food: ["Еда для виона", "restaurant"], };
const shelfOf = (ware: Ware) => ware.sku.startsWith("food:") ? "food" : ware.sku.startsWith("persona:") ? "roles" : ware.sku.startsWith("gift:") ? "gifts" : ["ai", "storage", "disk", ""].includes(ware.section ?? "") ? "subs" : ware.section;
const wareArt = (ware: Ware) => ware.sku.startsWith("persona:") ? `/personas/${ware.sku.slice(8)}-v2-384.webp` : ware.sku.startsWith("gift:") ? `/gifts/${ware.sku.replace("gift:", "").replace("gift-", "")}-v2-384.webp` : "";
export function ShopSection({ go, shelf }: { go: Go; shelf?: string }) {
  const load = useLoad<Shop>("/shop"), shop = load.data, [open, setOpen] = useState(shelf ?? "all"), [pick, setPick] = useState<Ware | null>(null), [busy, setBusy] = useState(false), orders = useRef(new Map<string, string>());
  useEffect(() => { if (shelf) setOpen(shelf); }, [shelf]);
  const buy = async (sku: string, many?: number) => {
    const name = `${sku}*${many ?? 1}`, order = orders.current.get(name) ?? uid();
    orders.current.set(name, order);
    setBusy(true);
    // The same purchase asked again after a lost answer is not paid twice: the number of the order stays until it is known what happened.
    try { await post("/shop", { action: "buy", sku, count: many, order }, order); orders.current.delete(name); toast("Куплено"); setPick(null); await load.reload(); } catch (error) { if (!(error instanceof WireError && error.offline)) orders.current.delete(name); fail(error); } finally { setBusy(false); }
  };
  if (!shop) return <Page title="Магазин">{load.error ? <Trouble error={load.error} retry={() => void load.reload()} onLogin={() => go({ at: "login" })} /> : <Bones rows={4} tall={120} />}</Page>;
  const all = [...shop.items, ...(shop.gifts ?? [])], shelves = [...new Set(all.map(shelfOf))], balance = shop.wallet?.balance ?? null, until = (sku: string) => /premium/.test(sku) ? shop.mine?.premium : /vpn|connect/.test(sku) ? shop.mine?.vpn : /mega/.test(sku) ? shop.mine?.mega : null, shown = shelves.includes(open) ? open : "all";
  return (
    <Page size="wide" title="Магазин" actions={balance !== null ? <Button icon="toll" onClick={() => go({ at: "bank" })}>{vubles(balance)}</Button> : <Button look="main" onClick={() => go({ at: "login" })}>Войти</Button>}>
      <Chips value={shown} onChange={setOpen} items={[["all", "Всё"] as const, ...shelves.map((id) => [id, SHELVES[id]?.[0] ?? id] as const)]} />
      {shelves.filter((id) => shown === "all" || shown === id).map((id) => <section key={id}><Title more={shown === "all" && all.filter((ware) => shelfOf(ware) === id).length > 6 ? <Button look="plain" className="small" onClick={() => setOpen(id)}>Показать все</Button> : undefined}>{SHELVES[id]?.[0] ?? id}</Title>
        <div className={cx("wares", (id === "subs" || !SHELVES[id]) && "big")}>{all.filter((ware) => shelfOf(ware) === id).slice(0, shown === "all" ? 6 : 200).map((ware) => { const art = wareArt(ware), end = until(ware.sku); return (
          <button type="button" key={ware.sku} className="ware glass" onClick={() => setPick(ware)}>
            {ware.sku.startsWith("food:") ? <span className="ware-food"><img src={`/food/${ware.sku.slice(5)}.webp`} alt="" /></span> : art ? <Img src={art} className="ware-art" /> : <span className="ware-ico"><Icon name={/premium/.test(ware.sku) ? "workspace_premium" : /vpn|connect/.test(ware.sku) ? "shield_lock" : /mega|disk/.test(ware.sku) ? "cloud" : "shopping_bag"} size={34} /></span>}
            <b>{ware.title}</b>{ware.note && <small>{ware.note}</small>}{end && Date.parse(end) > Date.now() && <span className="tag ok">до {day(end)}</span>}<span className="price">{grouped(ware.price)} <i>вуб.</i></span>
          </button>); })}</div></section>)}
      {pick && (pick.sku.startsWith("food:") && foodOf(pick.sku.slice(5)) ? <FoodBuy food={{ id: pick.sku.slice(5) as FoodId, price: pick.price, joy: foodOf(pick.sku.slice(5))!.joy, count: 0 }} balance={balance ?? 0} onClose={() => setPick(null)} onTopup={() => go({ at: "bank", sub: "topup" })} onBought={() => { setPick(null); void load.reload(); }} />
        : <Sheet title={pick.title} onClose={() => setPick(null)} foot={pick.sku.startsWith("gift:") ? undefined : balance === null ? <Button look="main" onClick={() => go({ at: "login" })}>Войти</Button> : balance < pick.price ? <Button look="main" onClick={() => go({ at: "bank", sub: "topup" })}>Не хватает {vubles(pick.price - balance)}. Пополнить</Button> : <Button look="main" busy={busy} onClick={() => void buy(pick.sku)}>Купить за {vubles(pick.price)}</Button>}>{wareArt(pick) && <Img src={wareArt(pick)} className="ware-look" />}{pick.note && <p className="muted">{pick.note}</p>}{pick.sku.startsWith("gift:") && <GiftTo ware={pick} balance={balance ?? 0} onDone={() => { setPick(null); void load.reload(); }} />}</Sheet>)}
    </Page>
  );
}
function GiftTo({ ware, balance, onDone }: { ware: Ware; balance: number; onDone: () => void }) {
  const [to, setTo] = useState(""), [note, setNote] = useState(""), [busy, setBusy] = useState(false), key = useRef(uid());
  return <form className="col" onSubmit={(event) => { event.preventDefault(); if (!to.trim() || balance < ware.price) return; setBusy(true); void post("/shop", { action: "gift", sku: ware.sku, to: to.trim(), note: note.trim() || undefined, order: key.current }, key.current).then(() => { toast("Подарок отправлен"); onDone(); }).catch(fail).finally(() => setBusy(false)); }}><Field label="Кому подарить" icon="alternate_email" placeholder="юзернейм" value={to} onChange={(event) => setTo(event.target.value)} />{to.trim() && <><Field label="Открытка" value={note} maxLength={120} onChange={(event) => setNote(event.target.value)} /><Button type="submit" look="main" icon="redeem" busy={busy} disabled={balance < ware.price}>Подарить</Button></>}</form>;
}
export function FoodBuy({ food, favorite, balance, onClose, onTopup, onBought }: { food: { id: FoodId; price: number | null; joy: number; count: number }; favorite?: boolean; balance: number; onClose: () => void; onTopup: () => void; onBought: () => void }) {
  const [many, setMany] = useState(1), [busy, setBusy] = useState(false), order = useMemo(() => uid(), [many]), cost = foodCost(food.price ?? 0, many), off = discountOf(many); // eslint-disable-line react-hooks/exhaustive-deps
  const buy = async () => { setBusy(true); try { await post("/shop", { action: "buy", sku: `food:${food.id}`, count: many, order }, order); toast(`Куплено: ${foodOf(food.id)?.title.ru}, ${many}`); onBought(); } catch (error) { fail(error); } setBusy(false); };
  return <Sheet title={foodOf(food.id)?.title.ru ?? "Еда"} onClose={onClose} foot={balance < cost ? <Button look="main" className="full" onClick={onTopup}>Не хватает {vubles(cost - balance)}. Пополнить</Button> : <Button look="main" className="full" busy={busy} onClick={() => void buy()}>Купить за {vubles(cost)}</Button>}>
    <div className="food-look"><img src={`/food/${food.id}.webp`} alt="" /><p><b>+{food.joy} к радости</b>{favorite && <span className="tag gold">Любимое</span>}<br /><small className="muted">{off ? `Скидка ${off}% за количество` : "От 10 штук дешевле"}</small></p></div>
    <Chips value={String(many)} onChange={(next) => setMany(Number(next))} items={[1, 5, 10, 50, 100].map((one) => [String(one), count(one, "штука", "штуки", "штук")] as const)} />
  </Sheet>;
}
