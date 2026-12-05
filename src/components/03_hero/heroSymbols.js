// The hero logo's shapes for the story chapters (Hero.js, LiquidLogo.js):
// variations of the triangle. Each has its outline twice: in shader units
// (1000 x 1000, for the liquid metal) and in CSS px (250 x 250, for the SVG
// fallback and the asteroid's debris). All keep the triangle's incentre
// (500, 309): the black hole, the intro spring and the story ping sit there.

const CX = 500;
const CY = 309;
// the logo triangle (downward)
const A = [0, 0];
const B = [1000, 0];
const C = [497.2, 1000];
const TRIANGLE = [A, C, B];

const fmt = (n) => +n.toFixed(1);
// Signed area: solids run one way, holes the other (nonzero fill).
const area = (p) =>
  p.reduce((a, [x, y], i) => {
    const [u, v] = p[(i + 1) % p.length];
    return a + x * v - u * y;
  }, 0);
const orient = (p, sign) =>
  Math.sign(area(p)) === sign ? p : [...p].reverse();
const solid = (p) => orient(p, -1);
const hole = (p) => orient(p, 1);
const toPath = (polys, k) =>
  polys
    .map(([first, ...rest]) => {
      const tail = rest.map(([x, y]) => `L${fmt(x * k)} ${fmt(y * k)}`);
      return `M${fmt(first[0] * k)} ${fmt(first[1] * k)}${tail.join("")}Z`;
    })
    .join("");
const shape = (polys) => ({
  units: toPath(polys, 1),
  px: toPath(polys, 0.25),
});

// The triangle scaled about its incentre: the edges stay parallel, so a
// frame has the same width all round.
const scaled = (p, f) =>
  p.map(([x, y]) => [CX + (x - CX) * f, CY + (y - CY) * f]);
// A downward triangle like the logo: top edge from x to x + w at y = top.
const down = (x, top, w) => [
  [x, top],
  [x + w * 0.4972, top + w],
  [x + w, top],
];

// STILL HERE: rebuilt layer by layer, in bands.
const bands = (() => {
  const left = (y) => (C[0] * y) / 1000;
  const right = (y) => 1000 - ((1000 - C[0]) * y) / 1000;
  const band = ([a, b]) =>
    solid([
      [left(a), a],
      [left(b), b],
      [right(b), b],
      [right(a), a],
    ]);
  return [
    band([0, 200]),
    band([250, 430]),
    band([480, 650]),
    solid([[left(700), 700], C, [right(700), 700]]),
  ];
})();

// PATTERN: twice the triangle, a frame round a core.
const echo = [
  solid(TRIANGLE),
  hole(scaled(TRIANGLE, 0.8)),
  solid(scaled(TRIANGLE, 0.56)),
];

// BIG PICTURE: the triangle as a pyramid seen from above, three faces
// meeting in the middle (each pulled in a little: thin seams).
const facets = [
  [A, C],
  [C, B],
  [B, A],
].map(([p, q]) => {
  const face = [p, q, [CX, CY]];
  const mx = (p[0] + q[0] + CX) / 3;
  const my = (p[1] + q[1] + CY) / 3;
  return solid(
    face.map(([x, y]) => [mx + (x - mx) * 0.9, my + (y - my) * 0.9]),
  );
});

// WE: three triangles side by side, the middle one larger.
const trio = (() => {
  const w = 440;
  const top = CY - 0.309 * w;
  return [
    down(10, top, 250),
    down(CX - w / 2, top, w),
    down(740, top, 250),
  ].map(solid);
})();

export const SYMBOLS = {
  // the logo itself, exactly as before
  triangle: { units: "M0 0L497.2 1000L1000 0Z", px: "m0 0 124.3 250L250 0Z" },
  bands: shape(bands),
  echo: shape(echo),
  facets: shape(facets),
  trio: shape(trio),
};
