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

// ---------- right now ----------

fetch("https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson")
  .then((r) => r.json())
  .then((d) => {
    const n: number = d.features.length;
    if (n) find("#hour").textContent = `In the past hour alone, the USGS has listed ${n} ${n === 1 ? "quake" : "quakes"}.`;
  })
  .catch(() => {}); // a nice extra, not needed
