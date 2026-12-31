const data = await (await fetch("runs.json")).json();
const $ = (id) => document.getElementById(id);
const usd = (cents) => `$${(cents / 100).toFixed(2)}`;
const still = matchMedia("(prefers-reduced-motion: reduce)");
const narrow = matchMedia("(max-width: 760px)");

// Each stop names the recorded step it shows, so its time and details come from the recording.
const pick = (kind, test = {}, nth = 0) => ({ kind, test, nth });
const create = (say, more) => ({ on: pick("request", { name: "create" }), say, go: [["in"]], ...more });
const confirm = (say, more) => ({ on: pick("request", { name: "confirm" }), say, go: [["in"]], ...more });
const queued = (say = "The saved message goes to the queue", nth = 0) => ({
  on: pick("queued", { event: "provider.authorization.requested" }, nth),
  say,
  go: [["queue"]],
});
const card = (say = "The card provider takes the payment", nth = 0) => ({ on: pick("provider", {}, nth), say, go: [["card"]] });
const books = (say = "Two matching lines go into the books", nth = 0) => ({
  on: pick("ledger", { effect: "capture" }, nth),
  say,
  go: [["books"]],
});
const asked = "The shop asks for a $25.00 payment";
const pays = "The customer presses Pay. PayRail saves it and answers right away";

const faults = [
  {
    id: "clicks",
    name: "Pay is pressed 8 times",
    icon: "M9 11V5a2 2 0 0 1 4 0v6l4 1a3 3 0 0 1 2 3l-1 6H9l-4-6 2-2zM4 5l2 1M11 1v0M18 5l-2 1",
    end: "8 presses, 1 charge",
    lanes: { in: 8 },
    stops: [
      create("Eight presses arrive at the same moment, all with the same key", { all: "same payment" }),
      confirm("PayRail takes one payment and gives all eight the same answer", { all: "same answer" }),
      queued("One message goes to the queue"),
      card(),
      books(),
    ],
    without: {
      id: "clicks_without_key",
      end: "8 presses, 8 charges",
      lanes: { in: 8, queue: 8, card: 8, books: 8 },
      stops: [
        create("Eight presses arrive, each with its own key", { all: "8 different payments" }),
        confirm("PayRail cannot tell they are one order, so it takes all eight", { all: "8 answers" }),
        queued("Eight messages go to the queue"),
        card("The card provider takes $25.00 eight times"),
        books("The customer paid $200.00 for a $25.00 order"),
      ],
    },
  },
  {
    id: "lost_reply",
    name: "The shop loses the reply",
    icon: "M4 6h16v9H9l-5 4zM9 9l6 4M15 9l-6 4",
    end: "Asked twice, charged once",
    lanes: { in: 2 },
    stops: [
      create(asked),
      confirm("PayRail saves the payment, but the connection drops before the answer arrives", { go: [["in"], ["in", "lose"]] }),
      queued("PayRail carries on, because the payment is already saved"),
      card(),
      books(),
      {
        on: pick("request", { name: "confirm" }, 1),
        say: "The shop asks again with the same key and gets the saved answer",
        go: [["in", "second"], ["in", "back"]],
      },
    ],
    without: {
      id: "lost_reply_without_key",
      end: "Asked twice, charged twice",
      lanes: { in: 2, queue: 2, card: 2, books: 2 },
      stops: [
        create(asked),
        confirm("PayRail saves the payment, but the connection drops before the answer arrives", { go: [["in"], ["in", "lose"]] }),
        card("The card provider takes the payment"),
        books(),
        { on: pick("request", { name: "create" }, 1), say: "The shop asks again with a new key, so it looks like a new order", go: [["in", "second"]] },
        { on: pick("provider", {}, 1), say: "The card provider takes $25.00 again", go: [["queue", "second"], ["card", "second"]] },
        { on: pick("ledger", {}, 1), say: "The customer paid twice", go: [["books", "second"]] },
      ],
    },
  },
  {
    id: "provider_silent",
    name: "The bank's reply is lost",
    icon: "M3 9l9-5 9 5zM5 9v8M10 9v8M14 9v8M19 9v8M3 20h18",
    end: "Asked twice, charged once",
    stops: [
      create(asked),
      confirm(pays),
      queued(),
      { ...card("The provider takes the money, but its answer never comes back"), go: [["card"], ["card", "lose"]] },
      { ...books("PayRail asks again under the same name, gets the first answer, and fills in the books"), go: [["card"], ["card", "back"], ["books"]] },
    ],
  },
  {
    id: "crash",
    name: "The server is killed",
    icon: "M4 4h16v7H4zM4 15h7M4 15v5h9M13 12l-3 5h5l-3 5M7 7.500h2",
    end: "Killed halfway, charged once",
    stops: [
      create(asked),
      confirm(pays),
      { on: pick("killed"), say: "The server is killed before it sends the message", dark: "payrail" },
      { on: pick("restarted"), say: "It starts again and finds the unsent message in its database" },
      queued(),
      card(),
      books(),
    ],
  },
  {
    id: "lost_message",
    name: "A message disappears",
    icon: "M3 6h18v12H3zM3 7l9 6 9-6",
    end: "Found after 2 minutes, charged once",
    stops: [
      create(asked),
      confirm(pays),
      { on: pick("dropped"), say: "The queue goes down and the message is gone", go: [["queue", "vanish"]], dark: "queue" },
      { on: pick("provider"), say: "PayRail sees a payment stuck for 2 minutes and asks the provider itself", go: [["around"]] },
      books(),
    ],
  },
  {
    id: "declined",
    name: "The card is declined",
    icon: "M3 6h18v12H3zM3 10h18M14 14l4 0",
    end: "Not paid, and nothing in the books",
    stops: [
      create(asked),
      confirm(pays),
      queued(),
      { ...card("The provider says no"), go: [["card"], ["card", "back"]] },
      { on: pick("saved", { event: "payment_intent.failed" }), say: "The payment is marked as failed. No money moved, so the books stay empty", go: [["queue", "back"]] },
    ],
  },
  {
    id: "two_refunds",
    name: "Two refunds at once",
    icon: "M8 5L4 9l4 4M4 9h11a5 5 0 0 1 0 10h-4",
    end: "One refund paid, one refused",
    lanes: { in: 2 },
    stops: [
      confirm(pays),
      card(),
      books(),
      { on: pick("request", { name: "refund" }), say: "Two $20.00 refunds arrive together for one $25.00 payment", go: [["in", "both"]] },
      {
        on: pick("ledger", { effect: "refund" }),
        say: "One is paid back. The other is refused, because only $5.00 is left",
        go: [["books"]],
        refund: true,
      },
    ],
  },
  {
    id: "edited_books",
    name: "Someone edits the books",
    icon: "M5 4h11l3 3v13H5zM9 15l6-6 2 2-6 6H9z",
    end: "The books did not change",
    stops: [
      confirm(pays),
      card(),
      books(),
      { on: pick("edit"), say: "Someone with database access changes $25.00 to $99.00. The database refuses", shake: true },
      { on: pick("edit", {}, 1), say: "They try to delete the lines instead. Refused again", shake: true },
    ],
  },
  {
    id: "normal",
    name: "Nothing goes wrong",
    icon: "M5 12l5 5 9-10",
    end: "1 press, 1 charge",
    stops: [create(asked), confirm(pays), queued(), card(), books()],
  },
];

const places = {
  shop: ["Shop", 70, 0],
  payrail: ["PayRail", 360, 0],
  queue: ["Queue", 640, 0],
  card: ["Card provider", 910, 0],
  books: ["Books", 640, 195],
};
const edges = { in: ["shop", "payrail"], queue: ["payrail", "queue"], card: ["queue", "card"], books: ["payrail", "books"], around: ["payrail", "card"] };

let fault = faults[0];
let run = fault;
let at = 0;
let playing = 0;

const P = (a, c) => (narrow.matches ? [122 + c * 0.99, 44 + a * 0.66] : [a, 150 + c]);
const gap = (n, edge) => (n <= 2 ? 27 : edge === "books" ? 5.5 : 15);
const offset = (i, n, edge) => (i - (n - 1) / 2) * gap(n, edge);
const lanes = (edge) => run.lanes?.[edge] ?? 1;
const used = (edge) => run.stops.some((s) => s.go?.some((g) => g[0] === edge));

function track(edge, i) {
  const d = offset(i, lanes(edge), edge);
  const line = (...points) => `M${points.map((p) => P(...p).join(" ")).join("L")}`;
  const turn = (from, corner, to) => {
    const near = (p) => corner.map((x, k) => x + Math.sign(p[k] - x) * Math.min(46, Math.abs(p[k] - x)));
    return `${line(from, near(from))}Q${P(...corner).join(" ")} ${P(...near(to)).join(" ")}L${P(...to).join(" ")}`;
  };
  const [from, to] = edges[edge].map((p) => places[p]);
  if (edge === "books") return turn([from[1] - d, 0], [from[1] - d, to[2] + d], [to[1], to[2] + d]);
  if (edge === "around") {
    const first = turn([from[1], 0], [from[1], -105], [(from[1] + to[1]) / 2, -105]);
    return first + turn([(from[1] + to[1]) / 2, -105], [to[1], -105], [to[1], 0]).replace("M", "L");
  }
  return line([from[1], d], [to[1], d]);
}

function drawMap() {
  const box = narrow.matches ? "0 16 380 654" : used("around") ? "30 28 940 344" : "30 44 940 328";
  const width = (edge) => (lanes(edge) <= 2 ? 13 : edge === "books" ? 3 : 8);
  const tracks = Object.keys(edges)
    .filter((e) => e !== "around" || used(e))
    .flatMap((e) =>
      Array.from({ length: lanes(e) }, (_, i) => `<path id="${e}${i}" class="track ${e} ${used(e) ? "" : "idle"}" stroke-width="${width(e)}" d="${track(e, i)}"/>`),
    );
  const stations = Object.entries(places).map(([id, [name, a, c]]) => {
    const n = Math.max(...Object.keys(edges).filter((e) => edges[e].includes(id)).map(lanes));
    const long = (n - 1) * gap(n, id) + 40;
    const [x, y] = P(a, c);
    const [w, h] = narrow.matches ? [long, 40] : [40, long];
    const beside = `x="${x + w / 2 + 12}" y="${y + 7}"`;
    let text = `x="${x}" y="${y + h / 2 + 28}" text-anchor="middle"`;
    if (id === "books") text = beside;
    if (id === "payrail") text = used("around") ? `x="${x - 26}" y="${y - 24}" text-anchor="end"` : `x="${x}" y="${y - h / 2 - 14}" text-anchor="middle"`;
    if (narrow.matches) text = id === "books" ? `x="${x}" y="${y + 44}" text-anchor="middle"` : id === "payrail" ? `x="${x + w / 2 + 10}" y="${y - 20}"` : beside;
    return `<g class="station" id="at-${id}"><rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" rx="20"/><text ${text}>${name}</text></g>`;
  });
  $("map").innerHTML = `<svg viewBox="${box}" role="img" aria-label="Map of the payment from the shop to the books">${tracks.join("")}${stations.join("")}<g id="trains"></g></svg>`;
}

function steps(stop) {
  const { kind, test, nth } = stop.on;
  const found = data[run.id].steps.filter((s) => s.kind === kind && Object.entries(test).every(([k, v]) => s[k] === v));
  return stop.all || stop.on.test.name === "refund" ? found : [found[nth]];
}

const time = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
const paths = { create: "/v1/payment_intents", confirm: "/v1/payment_intents/{id}/confirm", refund: "/v1/payment_intents/{id}/refunds" };

function wire(stop) {
  const found = steps(stop);
  const first = found[0];
  const show = (s) =>
    [
      `POST ${paths[s.name]}`,
      `Idempotency-Key: ${s.key}`,
      "",
      s.lost ? "The shop hung up before reading the answer." : `${s.status}, after ${s.ms} ms`,
      s.lost ? "" : JSON.stringify(JSON.parse(s.reply), null, 2),
    ].join("\n");
  if (first.kind === "request") return [...new Set(found.map((s) => s.key))].slice(0, 2).map((key) => show(found.find((s) => s.key === key))).join("\n\n") + (stop.all ? `\n\n8 requests: ${stop.all}.` : "");
  if (first.kind === "ledger") return first.entries.map((e) => `${e.account.padEnd(18)} ${e.debit ? `debit  ${usd(e.debit)}` : `credit ${usd(e.credit)}`}`).join("\n");
  if (first.kind === "edit") return `${first.sql}\n\nERROR: ${first.answer}`;
  if (first.kind === "queued" || first.kind === "saved") return `event: ${first.event}`;
  if (first.kind === "provider") return `provider answer: ${first.answer}`;
  return { killed: "docker kill", restarted: "Back up and answering.", dropped: "Queue killed. The message is marked as sent, but nobody received it." }[first.kind];
}

function ticket() {
  const until = steps(run.stops[at])[0].t;
  const last = at === run.stops.length - 1;
  const seen = data[run.id].steps.filter((s) => last || s.t <= until + 60);
  const shown = (kind) => (at < 0 ? [] : seen.filter((s) => s.kind === kind));
  const entries = shown("ledger").flatMap((l) => l.entries);
  const sum = (account) => entries.filter((e) => e.account === account).reduce((n, e) => n + e.debit - e.credit, 0);
  const owed = sum("provider_clearing");
  const charges = shown("ledger").filter((l) => l.effect === "capture");
  const charged = charges.length * 2500;
  const refunded = shown("ledger").filter((l) => l.effect === "refund").reduce((n, l) => n + l.entries[0].debit, 0);
  $("ticket").classList.toggle("wrong", charged > 2500);
  $("ticket").innerHTML = `
    <p>Customer charged</p>
    <strong>${usd(charged)}</strong>
    <p class="end">${last ? run.end : "&nbsp;"}</p>
    <dl>
      <div><dt>Charges</dt><dd>${charges.length}</dd></div>
      ${run.id === "two_refunds" ? `<div><dt>Paid back</dt><dd>${usd(refunded)}</dd></div>` : ""}
      <div><dt>Provider owes PayRail</dt><dd>${usd(owed)}</dd></div>
      <div><dt>PayRail owes the shop</dt><dd>${usd(-sum("merchant_payable"))}</dd></div>
    </dl>`;
}

function show(index) {
  at = index;
  const stop = run.stops[at];
  $("say").textContent = stop.say;
  document.querySelectorAll("#stops button").forEach((b, i) => {
    b.toggleAttribute("aria-current", i === at);
    b.classList.toggle("past", i < at);
  });
  document.querySelectorAll(".station").forEach((s) => s.classList.toggle("dark", s.id === `at-${stop.dark}`));
  $("wire").textContent = wire(stop);
  $("at-books").classList.toggle("shake", Boolean(stop.shake));
}

function train(edge, how, stop) {
  const n = lanes(edge);
  const all = n > 2 || how === "both";
  const chosen = all ? [...Array(n).keys()] : [how === "second" || (how === "back" && n === 2) ? 1 : 0];
  const small = n > 2;
  const away = how === "lose" || how === "back";
  const [w, h] = small ? (narrow.matches ? [10, 28] : [28, 10]) : [52, 24];
  return Promise.all(
    chosen.map((i) => {
      const path = $(`${edge}${i}`);
      const long = path.getTotalLength();
      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.setAttribute("class", away ? "train reply" : "train");
      const label = small ? "" : `<text y="5" text-anchor="middle">${how === "both" || stop.refund ? "$20" : how === "lose" || how === "back" ? "reply" : "$25"}</text>`;
      g.innerHTML = `<rect x="${-w / 2}" y="${-h / 2}" width="${w}" height="${h}" rx="${Math.min(w, h) / 2}"/>${label}`;
      $("trains").append(g);
      const lasts = edge === "around" || edge === "books" ? 1500 : 1000;
      const reach = how === "lose" || how === "vanish" ? 0.5 : 1;
      const wait = small ? i * 35 : 0;
      const born = performance.now();
      const mine = playing;
      return new Promise((done) => {
        const step = (now) => {
          const p = Math.min(1, Math.max(0, (now - born - wait) / lasts));
          const eased = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
          const spot = path.getPointAtLength(long * (away ? 1 - eased * reach : eased * reach));
          g.setAttribute("transform", `translate(${spot.x} ${spot.y})`);
          if (mine !== playing) return g.remove();
          if (p < 1) return requestAnimationFrame(step);
          g.classList.add(reach < 1 ? "broken" : "arrived");
          setTimeout(() => g.remove(), reach < 1 ? 900 : 200);
          done();
        };
        requestAnimationFrame(step);
      });
    }),
  );
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function play(from = 0) {
  const mine = ++playing;
  setButton(true);
  $("trains").replaceChildren();
  for (let i = from; i < run.stops.length; i++) {
    show(i);
    for (const [edge, how] of run.stops[i].go ?? []) {
      await train(edge, how, run.stops[i]);
      if (mine !== playing) return;
    }
    ticket();
    await pause(run.stops[i].go ? 1100 : 2200);
    if (mine !== playing) return;
  }
  setButton(false);
}

function setButton(on) {
  const last = at === run.stops.length - 1;
  $("play").innerHTML = on
    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg><span>Pause</span>`
    : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${last ? "M5 12a7 7 0 1 0 2.200-5.100M5 4v4.500h4.500" : "M8 5l11 7-11 7z"}"/></svg><span>${last ? "Play again" : "Play"}</span>`;
  $("play").dataset.on = on ? "1" : "";
}

function jump(i) {
  playing++;
  $("trains").replaceChildren();
  show(i);
  ticket();
  setButton(false);
}

function open(next, moving = true) {
  run = next;
  $("switch").hidden = !fault.without;
  $("switch").innerHTML = [
    [fault, "Same key each time"],
    [fault.without, "New key each time"],
  ]
    .map(([r, label]) => `<button type="button" aria-pressed="${r === run}">${label}</button>`)
    .join("");
  $("stops").innerHTML = run.stops.map((s) => `<li><button type="button"><time>${time(steps(s)[0].t)}</time><span>${s.say}</span></button></li>`).join("");
  drawMap();
  if (moving && !still.matches) {
    at = 0;
    ticketEmpty();
    play();
  } else jump(run.stops.length - 1);
}

function ticketEmpty() {
  show(0);
  ticket();
}

function choose(next) {
  fault = next;
  document.querySelectorAll("#faults button").forEach((b, i) => b.setAttribute("aria-pressed", faults[i] === fault));
  open(fault);
}

$("faults").innerHTML = faults
  .map((f) => `<button type="button"><i><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${f.icon}"/></svg></i><span>${f.name}</span></button>`)
  .join("");
$("faults").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  choose(faults[[...$("faults").children].indexOf(button)]);
  if (narrow.matches) document.querySelector(".trip").scrollIntoView({ behavior: still.matches ? "auto" : "smooth" });
});
$("switch").addEventListener("click", (e) => {
  const button = e.target.closest("button");
  if (button) open([...$("switch").children].indexOf(button) ? fault.without : fault);
});
$("stops").addEventListener("click", (e) => {
  const item = e.target.closest("li");
  if (item) jump([...$("stops").children].indexOf(item));
});
$("play").addEventListener("click", () => {
  if ($("play").dataset.on) return jump(at);
  play(at === run.stops.length - 1 ? 0 : at);
});
narrow.addEventListener("change", () => open(run, false));
choose(faults[0]);
