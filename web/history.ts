const find = <T extends Element = HTMLElement>(s: string, from: ParentNode = document) => from.querySelector<T>(s)!;
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- the seismograph ----------

interface Tool {
  period: number; // seconds for one free swing
  damping: number; // 0 swings forever, 1 returns without overshooting
  note: string;
}

const TOOLS: Record<string, Tool> = {
  early: { period: 0.6, damping: 0.02, note: "Early instruments had little to stop the weight. It keeps bouncing after the ground is still, so the line shows more shaking than there was." },
  damped: { period: 0.8, damping: 0.7, note: "Damping acts like a brake. The weight settles as soon as the ground does, so the line follows the real movement closely." },
  chip: { period: 0, damping: 1, note: "A chip feels how hard it is pushed, not how far it moves. Sudden jolts stand out, and slow swaying almost disappears." },
};

const canvas = find<HTMLCanvasElement>("#sim");
const STEP = 1 / 240;
const TRACE_S = 7;
let tool = TOOLS.early!;
let hand = 0; // where the visitor has dragged the ground, in pixels
let ground = 0;
let speed = 0;
let weight = 0; // the weight's offset from its resting place in the frame
let weightSpeed = 0;
let quakeAt = -Infinity;
let clock = 0;
const line: { ground: number; pen: number }[] = [];

/** A small first wave, then a stronger, slower second one that fades. */
function quakeMotion(t: number): number {
  if (t < 0 || t > 6) return 0;
  const first = 5 * Math.min(1, t * 5) * Math.exp(-t * 1.6) * Math.sin(2 * Math.PI * 5.2 * t);
  const u = t - 1.1;
  const second = u < 0 ? 0 : 30 * Math.min(1, u * 3) * Math.exp(-u * 1.25) * (Math.sin(2 * Math.PI * 2.1 * u) + 0.45 * Math.sin(2 * Math.PI * 3.3 * u + 1));
  return first + second;
}

function advance(): void {
  clock += STEP;
  const target = hand + quakeMotion(clock - quakeAt);
  // The ground follows its target smoothly, so a jerky hand doesn't mean infinite force.
  const push = (target - ground) * 3600 - speed * 110;
  speed += push * STEP;
  ground += speed * STEP;
  if (tool.period) {
    const w = (2 * Math.PI) / tool.period;
    weightSpeed += (-push - 2 * tool.damping * w * weightSpeed - w * w * weight) * STEP;
    weight += weightSpeed * STEP;
    weight = Math.max(-70, Math.min(70, weight));
  } else {
    weight = Math.max(-70, Math.min(70, -push / 260));
    weightSpeed = 0;
  }
}

function draw(): void {
  const scale = Math.min(2, devicePixelRatio);
  const [w, h] = [canvas.clientWidth, canvas.clientHeight];
  if (canvas.width !== Math.round(w * scale)) canvas.width = Math.round(w * scale);
  if (canvas.height !== Math.round(h * scale)) canvas.height = Math.round(h * scale);
  const c = canvas.getContext("2d")!;
  const style = getComputedStyle(document.documentElement);
  const colour = (name: string) => style.getPropertyValue(name).trim();
  const [ink, soft, red] = [colour("--ink"), colour("--soft"), colour("--official")];
  c.setTransform(scale, 0, 0, scale, 0, 0);
  c.clearRect(0, 0, w, h);

  const narrow = w < 560;
  const penX = narrow ? 104 : 190;
  const middle = h * 0.42;
  c.save();
  c.translate(0, ground * 0.7);

  // Paper, fixed to the ground.
  const paperTop = 34;
  const paperEnd = w - 16;
  c.fillStyle = "#fffaf0";
  c.strokeStyle = "#d9cdb4";
  c.lineWidth = 1;
  c.beginPath();
  c.roundRect(penX - 4, paperTop, paperEnd - penX + 4, h - paperTop - 62, 8);
  c.fill();
  c.stroke();
  c.save();
  c.clip();
  c.strokeStyle = "#efe5cf";
  const second = (paperEnd - penX) / TRACE_S;
  for (let x = penX + second - ((clock % 1) - 1) * second; x < paperEnd + second; x += second) {
    c.beginPath();
    c.moveTo(x - second, paperTop);
    c.lineTo(x - second, h);
    c.stroke();
  }
  const trace = (key: "ground" | "pen", y: number, stroke: string, width: number, size: number) => {
    c.beginPath();
    for (let i = 0; i < line.length; i++) c.lineTo(penX + ((line.length - 1 - i) / 60) * second, y + line[i]![key] * size);
    c.strokeStyle = stroke;
    c.lineWidth = width;
    c.lineJoin = "round";
    c.stroke();
  };
  const low = h - 92;
  trace("ground", low, "#8a8272", 1.5, 0.42);
  trace("pen", middle, "#c93a25", 2.2, 0.85);
  c.restore();
  c.font = '600 12px "Avenir Next", system-ui, sans-serif';
  c.textAlign = "right";
  c.fillStyle = "#8d3022";
  c.fillText("What it draws", paperEnd - 10, paperTop + 18);
  c.fillStyle = "#6d6657";
  c.fillText("What the ground did", paperEnd - 10, low - 18);

  // Frame, fixed to the ground too.
  const left = narrow ? 14 : 34;
  const mid = narrow ? 52 : 98;
  c.strokeStyle = soft;
  c.lineWidth = 7;
  c.lineCap = "round";
  c.beginPath();
  c.moveTo(left, h - 52);
  c.lineTo(left, 20);
  c.lineTo(mid + 14, 20);
  c.stroke();
  c.fillStyle = soft;
  c.fillRect(-50, h - 52, w + 100, 200);
  c.fillStyle = colour("--page");
  c.textAlign = "center";
  c.font = '600 13px "Avenir Next", system-ui, sans-serif';
  c.fillText("Ground", w / 2, h - 24);

  if (tool.period) {
    const y = middle + weight * 0.85;
    c.strokeStyle = ink;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(mid, 22);
    for (let i = 1; i <= 12; i++) c.lineTo(mid + (i % 2 ? 9 : -9) * (i < 12 ? 1 : 0), 22 + ((y - 24 - 22) * i) / 12);
    c.stroke();
    c.beginPath();
    c.moveTo(mid, y);
    c.lineTo(penX, y);
    c.stroke();
    c.fillStyle = ink;
    c.beginPath();
    c.roundRect(mid - 24, y - 24, 48, 48, 8);
    c.fill();
    c.fillStyle = red;
    c.beginPath();
    c.arc(penX, y, 5, 0, 7);
    c.fill();
  } else {
    c.fillStyle = ink;
    for (let i = -1; i <= 1; i++) c.fillRect(mid - 25, middle + i * 12 - 3, 50, 6);
    c.beginPath();
    c.roundRect(mid - 18, middle - 22, 36, 44, 5);
    c.fill();
    c.strokeStyle = ink;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(mid + 25, middle);
    c.lineTo(penX, middle + weight * 0.85);
    c.stroke();
    c.fillStyle = red;
    c.beginPath();
    c.arc(penX, middle + weight * 0.85, 5, 0, 7);
    c.fill();
  }
  c.restore();
}

let visible = false;
let last = 0;
let owed = 0;
let sampled = 0;
function run(now: number): void {
  if (!visible) return;
  owed += Math.min(0.1, (now - last) / 1000);
  last = now;
  for (; owed >= STEP; owed -= STEP) {
    advance();
    sampled += STEP;
    if (sampled >= 1 / 60) {
      sampled -= 1 / 60;
      line.push({ ground, pen: weight });
      if (line.length > TRACE_S * 60 + 2) line.shift();
    }
  }
  draw();
  requestAnimationFrame(run);
}
new IntersectionObserver(([entry]) => {
  const was = visible;
  visible = entry!.isIntersecting;
  if (!visible || was) return;
  last = performance.now();
  requestAnimationFrame(run);
}).observe(canvas);

canvas.onpointerdown = (e) => {
  canvas.setPointerCapture(e.pointerId);
  const from = e.clientX + e.clientY;
  // Sideways counts too, because on a phone an up-and-down drag scrolls the page.
  canvas.onpointermove = (m) => (hand = Math.max(-45, Math.min(45, m.clientX + m.clientY - from)));
  canvas.onlostpointercapture = () => {
    canvas.onpointermove = null;
    hand = 0;
  };
};
find("#quake").onclick = () => (quakeAt = clock);
const choose = (name: string) => {
  tool = TOOLS[name]!;
  weight = weightSpeed = 0;
  find("#tool-note").textContent = tool.note;
};
for (const input of document.querySelectorAll<HTMLInputElement>("input[name=tool]")) {
  if (input.checked) choose(input.value);
  input.onchange = () => {
    choose(input.value);
    quakeAt = clock + 0.2; // show the difference straight away
  };
}

// ---------- the timeline ----------

const timeline = find(".timeline");
const ink = find<SVGPathElement>(".ink");
const svg = find<SVGSVGElement>(".spine svg");

/** A trace down the page, quiet at first and livelier towards today. */
function drawSpine(): void {
  const h = timeline.clientHeight;
  const w = svg.clientWidth;
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  let d = `M${w / 2} 0`;
  for (let y = 4; y < h; y += 4) {
    const part = y / h;
    const burst = Math.max(0, Math.sin(y / 97) * Math.sin(y / 41)) ** 2;
    const swing = (0.04 + 0.4 * part) * (0.18 + burst) * w * Math.sin(y * 0.9);
    d += `L${(w / 2 + swing).toFixed(1)} ${y}`;
  }
  for (const p of svg.querySelectorAll("path")) p.setAttribute("d", d);
}

const moments = [...document.querySelectorAll<HTMLElement>(".moment")];
const years = new Map([...document.querySelectorAll<HTMLAnchorElement>(".years a")].map((a) => [a.hash.slice(1), a]));
let here = "";
function onScroll(): void {
  const box = timeline.getBoundingClientRect();
  ink.style.strokeDashoffset = String(1 - Math.min(1, Math.max(0, (innerHeight * 0.6 - box.top) / box.height)));
  const current = moments.findLast((m) => m.getBoundingClientRect().top < innerHeight * 0.5)?.id ?? "";
  if (current === here) return;
  years.get(here)?.classList.remove("here");
  here = current;
  const link = years.get(here);
  link?.classList.add("here");
  const bar = link?.parentElement;
  if (link && bar) bar.scrollTo({ left: link.offsetLeft - bar.clientWidth / 2 + link.clientWidth / 2, behavior: reduced ? "auto" : "smooth" });
}
addEventListener("scroll", onScroll, { passive: true });
new ResizeObserver(() => {
  drawSpine();
  onScroll();
}).observe(timeline);

const reveal = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    e.target.classList.remove("waiting");
    reveal.unobserve(e.target);
  }
}, { rootMargin: "0px 0px -12% 0px" });
for (const m of moments) {
  if (m.getBoundingClientRect().top > innerHeight) m.classList.add("waiting");
  reveal.observe(m);
}

// ---------- photos ----------

const viewer = find<HTMLDialogElement>("#viewer");
for (const button of document.querySelectorAll<HTMLButtonElement>(".photo")) {
  button.onclick = () => {
    const from = find<HTMLImageElement>("img", button);
    const big = find<HTMLImageElement>("img", viewer);
    [big.src, big.alt] = [from.src, from.alt];
    find("p", viewer).textContent = button.parentElement!.querySelector("figcaption")!.firstChild!.textContent;
    viewer.showModal();
  };
}
viewer.onclick = () => viewer.close();

// ---------- find the quake ----------

/** Seconds between the first and second wave, per km. Typical crust: 6 and 3.5 km/s. */
const GAP_PER_KM = 1 / 3.5 - 1 / 6;
const [WIDE, HIGH] = [320, 240]; // km across the made-up map
const CLOSE_KM = 9;
const SHOWN_S = 36;
const LEAD_S = 5; // quiet before the first wave

interface Spot {
  x: number;
  y: number;
}

const posts: Spot[] = [{ x: 62, y: 58 }, { x: 262, y: 84 }, { x: 138, y: 200 }];
const field = find<HTMLCanvasElement>("#field");
const records = [...document.querySelectorAll<HTMLElement>(".records > div")];
const far = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.y - b.y);
let pin: Spot;
let source: Spot;
let hinted = false;
let wonAt = 0;

function paper(c: HTMLCanvasElement): [CanvasRenderingContext2D, number, number] {
  const scale = Math.min(2, devicePixelRatio);
  const [w, h] = [c.clientWidth, c.clientHeight];
  [c.width, c.height] = [Math.round(w * scale), Math.round(h * scale)];
  const g = c.getContext("2d")!;
  g.scale(scale, scale);
  return [g, w, h];
}

function drawRecord(i: number): void {
  const [g, w, h] = paper(find<HTMLCanvasElement>("canvas", records[i]!));
  const ink = getComputedStyle(field);
  const [red, amber, teal] = ["--official", "--possible", "--network"].map((n) => ink.getPropertyValue(n));
  const gap = far(posts[i]!, source) * GAP_PER_KM;
  const x = (s: number) => (s / SHOWN_S) * w;
  const y = h * 0.6;
  g.lineWidth = 1.4;
  g.strokeStyle = ink.color;
  g.beginPath();
  for (let px = 0; px <= w; px += 0.75) {
    const t = (px / w) * SHOWN_S - LEAD_S;
    const p = t < 0 ? 0 : Math.min(1, t * 4) * Math.exp(-t * 0.5) * 0.3;
    const s = t < gap ? 0 : Math.min(1, (t - gap) * 3) * Math.exp(-(t - gap) * 0.33);
    g.lineTo(px, y + h * 0.34 * (0.025 * Math.sin(t * 23 + i) + p * Math.sin(t * 15 + i) + s * (Math.sin(t * 8.5) + 0.4 * Math.sin(t * 13 + i)) * 0.8));
  }
  g.stroke();
  const guess = far(posts[i]!, pin) * GAP_PER_KM;
  const match = Math.abs(far(posts[i]!, pin) - far(posts[i]!, source)) < CLOSE_KM;
  g.lineWidth = 3;
  g.strokeStyle = match ? teal! : amber!;
  g.beginPath();
  g.moveTo(x(LEAD_S + guess), h * 0.24);
  g.lineTo(x(LEAD_S + guess), h * 0.96);
  g.stroke();
  g.fillStyle = red!;
  g.fillRect(x(LEAD_S) - 1, h * 0.36, 2, h * 0.48);
  records[i]!.classList.toggle("match", match);
  find("span", records[i]!).textContent = match ? "Lined up" : guess < gap ? "Too close" : "Too far";
}

function drawField(now = 0): void {
  const [g, w, h] = paper(field);
  const ink = getComputedStyle(field);
  const [red, soft, line, teal, amber] = ["--official", "--soft", "--line", "--network", "--possible"].map((n) => ink.getPropertyValue(n));
  const k = Math.min(w / WIDE, h / HIGH);
  const at = (p: Spot): [number, number] => [w / 2 + (p.x - WIDE / 2) * k, h / 2 + (p.y - HIGH / 2) * k];
  g.strokeStyle = line!;
  for (let x = (w / 2) % (40 * k); x < w; x += 40 * k) g.strokeRect(x, -1, 0, h + 2);
  for (let y = (h / 2) % (40 * k); y < h; y += 40 * k) g.strokeRect(-1, y, w + 2, 0);
  const ring = (p: Spot, km: number, color: string, width: number, alpha = 1) => {
    g.globalAlpha = alpha;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.arc(...at(p), km * k, 0, 7);
    g.stroke();
    g.globalAlpha = 1;
  };
  if (hinted || wonAt) for (const p of posts) ring(p, far(p, source), teal!, 1.5, 0.75);
  if (wonAt && !reduced) for (let i = 0; i < 3; i++) {
    const t = (now - wonAt) / 1000 - i * 0.35;
    if (t > 0 && t < 2) ring(source, t * 130, red!, 3, 1 - t / 2);
  }
  g.font = "700 14px system-ui, sans-serif";
  g.textAlign = "center";
  posts.forEach((p, i) => {
    const [x, y] = at(p);
    g.fillStyle = soft!;
    g.beginPath();
    g.moveTo(x, y - 9);
    g.lineTo(x + 9, y + 7);
    g.lineTo(x - 9, y + 7);
    g.fill();
    g.fillStyle = ink.color;
    g.fillText("ABC"[i]!, x, y + 24);
  });
  const [x, y] = at(pin);
  g.fillStyle = wonAt ? red! : amber!;
  g.strokeStyle = ink.getPropertyValue("--halo");
  g.lineWidth = 3;
  g.beginPath();
  g.arc(x, y, 11, 0, 7);
  g.stroke();
  g.fill();
}

function celebrate(now: number): void {
  if (!wonAt) return;
  drawField(now);
  if (now - wonAt < 3000) requestAnimationFrame(celebrate);
}

function drawHunt(): void {
  records.forEach((_, i) => drawRecord(i));
  drawField(performance.now());
}

function movePin(x: number, y: number): void {
  if (wonAt) return;
  pin = { x: Math.max(4, Math.min(WIDE - 4, x)), y: Math.max(4, Math.min(HIGH - 4, y)) };
  drawHunt();
  if (!records.every((r) => r.classList.contains("match"))) return;
  wonAt = performance.now();
  const off = Math.round(far(pin, source));
  find("#find-note").textContent = `Found it, ${off < 1 ? "right on the spot" : `within ${off} km`}. Each sensor gives one circle, and the quake is where all three cross. Real networks do this in seconds, using many more sensors.`;
  requestAnimationFrame(celebrate);
}

function newHunt(): void {
  pin = { x: WIDE / 2, y: HIGH / 2 };
  do source = { x: 30 + Math.random() * (WIDE - 60), y: 25 + Math.random() * (HIGH - 50) };
  while (far(source, pin) < 55 || posts.some((p) => far(p, source) < 32));
  hinted = false;
  wonAt = 0;
  find("#find-note").textContent = "";
  drawHunt();
}

const aim = (e: PointerEvent) => {
  const box = field.getBoundingClientRect();
  const k = Math.min(box.width / WIDE, box.height / HIGH);
  movePin(WIDE / 2 + (e.clientX - box.left - box.width / 2) / k, HIGH / 2 + (e.clientY - box.top - box.height / 2) / k);
};
field.onpointerdown = (e) => {
  field.setPointerCapture(e.pointerId);
  aim(e);
};
field.onpointermove = (e) => {
  if (field.hasPointerCapture(e.pointerId)) aim(e);
};
field.onkeydown = (e) => {
  const move = { ArrowLeft: [-4, 0], ArrowRight: [4, 0], ArrowUp: [0, -4], ArrowDown: [0, 4] }[e.key];
  if (!move) return;
  e.preventDefault();
  movePin(pin.x + move[0]!, pin.y + move[1]!);
};
find("#hint").onclick = () => {
  hinted = true;
  if (!wonAt) find("#find-note").textContent = "Each circle shows how far that sensor is from the quake. Put the pin where all three cross.";
  drawHunt();
};
find("#again").onclick = newHunt;
newHunt();
new ResizeObserver(drawHunt).observe(field);
matchMedia("(prefers-color-scheme: dark)").onchange = drawHunt;

// ---------- people ----------

const tabs = [...document.querySelectorAll<HTMLButtonElement>(".faces button")];
function meet(n: number, focus = false): void {
  tabs.forEach((t, i) => {
    t.setAttribute("aria-selected", String(i === n));
    t.tabIndex = i === n ? 0 : -1;
    find(`#p${i}`).hidden = i !== n;
  });
  if (focus) tabs[n]!.focus();
}
tabs.forEach((t, i) => {
  t.onclick = () => meet(i);
  t.onkeydown = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (step) meet((i + step + tabs.length) % tabs.length, true);
  };
});

// ---------- right now ----------

fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson")
  .then((r) => r.json())
  .then((d) => {
    const n: number = d.features.length;
    if (n) find("#hour").textContent = `In the past hour alone, the USGS has listed ${n} ${n === 1 ? "quake" : "quakes"}.`;
  })
  .catch(() => {}); // a nice extra, not needed
