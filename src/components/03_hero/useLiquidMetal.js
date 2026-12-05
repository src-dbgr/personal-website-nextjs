import { useEffect } from "react";
import { createLiquidMetal, LIQUID_FRAME_IDLE_MS } from "./liquidMetal";

const MAX_DPR = 2;
const BUILD_SLICE_MS = 4; // mask build per frame (CPU)

/**
 * Runs the liquid-metal renderer (liquidMetal.js) on a canvas laid over a
 * shape: `d` is its SVG path data, `box` ({ x, y, w, h }) its bounding box in
 * the same units. `strokeRef` (optional) points at the SVG fallback path; its
 * CSS stroke-width is added to the shape (synthetic bold of the hero words).
 *
 * The canvas runs only while visible, at ~30 fps; with prefers-reduced-motion
 * it shows one still frame. Its three shimmer colours come from CSS
 * (--liquid-c1..3 on the root, per theme). Once the first frame is drawn the
 * root gets the class "liquid-gl", which hides the SVG fallback.
 *
 * A click (or tap) on the root sends a damped wave from that point and makes
 * the shape wobble briefly; it renders at full frame rate for that time.
 * `tuning` adjusts it per shape; pass a stable object (module constant):
 *   scale, tempo, strength  click wave (1 = logo)
 *   rim                     light-theme rim strength (0..1)
 *   bevel                   width of the rounded chrome edge, in units
 *   lum                     fixed luminance band [darkMin, darkMax,
 *                           lightMin, lightMax], e.g. under a label
 *   hitOn                   "click" (default) or "hover" (mouse only)
 * `cutRef` (optional) points at a text element inside the root whose
 * letters are cut out of the metal (button label): the page shows through
 * them. The element stays in the DOM for screen readers.
 * Without `d` (shape not measured yet) nothing runs.
 */

// Draws the letters of `label` in shape units (k units per CSS px, origin
// at the root's top-left corner), at the positions the browser laid them out.
function textHoles(label, root, k) {
  const origin = root.getBoundingClientRect();
  const style = getComputedStyle(label);
  const font = `${style.fontStyle} ${style.fontWeight} ${
    parseFloat(style.fontSize) * k
  }px ${style.fontFamily}`;
  // The baseline: bottom of an empty inline-block on it.
  const probe = document.createElement("span");
  probe.style.cssText =
    "display:inline-block;width:0;height:0;vertical-align:baseline";
  label.appendChild(probe);
  const baseline = (probe.getBoundingClientRect().bottom - origin.top) * k;
  probe.remove();
  const glyphs = [];
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.length; i++) {
      const ch = node.data[i];
      if (!ch.trim()) continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      glyphs.push([ch, (range.getBoundingClientRect().left - origin.left) * k]);
    }
  }
  return (ctx) => {
    ctx.font = font;
    ctx.textBaseline = "alphabetic";
    for (const [ch, left] of glyphs) ctx.fillText(ch, left, baseline);
  };
}
export default function useLiquidMetal(
  rootRef,
  canvasRef,
  strokeRef,
  d,
  box,
  tuning,
  cutRef,
) {
  const { x, y, w, h } = box;

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!d || !root || !canvas) return undefined;
    // Set up when the browser has a moment, not in the frame that mounts
    // the shape (the hero story swaps shapes right at the supernova); the
    // SVG fallback shows meanwhile.
    let cancelled = false;
    let teardown = null;
    const init = () => {
      if (!cancelled) teardown = setup(root, canvas);
    };
    const idle = window.requestIdleCallback
      ? window.requestIdleCallback(init, { timeout: 400 })
      : setTimeout(init, 0);
    return () => {
      cancelled = true;
      if (window.cancelIdleCallback) window.cancelIdleCallback(idle);
      else clearTimeout(idle);
      teardown?.();
    };
  }, [rootRef, canvasRef, strokeRef, d, x, y, w, h, tuning, cutRef]);

  function setup(root, canvas) {
    let metal = null;
    try {
      metal = createLiquidMetal(canvas, {
        d,
        box: { x, y, w, h },
        tuning,
      });
    } catch {
      metal = null;
    }
    if (!metal) return null;

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const isDark = () => document.body.classList.contains("dark-theme");
    const start = performance.now();
    let frame = 0;
    let visible = false;
    let last = 0;
    let lost = false;
    let busyUntil = 0; // click wobble running: render every frame
    let resizeTimer = 0;
    let building = 0; // frame of the mask build in progress

    const now = () => (performance.now() - start) / 1000;
    const readPalette = () => {
      const style = getComputedStyle(root);
      metal.setPalette(
        ["--liquid-c1", "--liquid-c2", "--liquid-c3"].map((name) =>
          style.getPropertyValue(name).trim().split(/\s+/).map(Number),
        ),
      );
    };
    let ready = false; // the first mask is built
    const render = (t) => {
      if (lost || !ready) return;
      metal.draw(t, isDark());
      // Only once: adding it every frame rewrites the class attribute, which
      // restarts CSS animations on the root (the story ping, globals.css).
      if (!root.classList.contains("liquid-gl"))
        root.classList.add("liquid-gl");
    };

    const rebuild = () => {
      // Layout size, not the on-screen box: a CSS transform (the logo's
      // intro scale) must not shrink the mask.
      const rect = { width: canvas.offsetWidth, height: canvas.offsetHeight };
      if (!rect.width) return;
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const stroke = strokeRef?.current
        ? parseFloat(getComputedStyle(strokeRef.current).strokeWidth) || 0
        : 0;
      const label = cutRef?.current;
      // The mask is built in slices of ~4 ms per frame (it blurs on the
      // CPU), so it never stalls an animation that runs meanwhile.
      const steps = metal.resizeSteps(
        Math.round(rect.width * dpr),
        Math.round(rect.height * dpr),
        stroke,
        label ? textHoles(label, root, w / root.offsetWidth) : null,
      );
      cancelAnimationFrame(building);
      const slice = () => {
        building = 0;
        const end = performance.now() + BUILD_SLICE_MS;
        let r = steps.next();
        while (!r.done && performance.now() < end) r = steps.next();
        if (!r.done) {
          building = requestAnimationFrame(slice);
          return;
        }
        ready = true;
        readPalette();
        render(still ? 0 : now());
        loop();
      };
      slice();
    };

    // The mask is rebuilt (blurred on the CPU) only once the size settles;
    // meanwhile the canvas just stretches. The first build starts at once.
    let built = false;
    const resize = () => {
      if (!built) {
        built = true;
        rebuild();
        return;
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(rebuild, 150);
    };

    function tick(ms) {
      frame = 0;
      if (!visible || still || lost) return;
      if (now() < busyUntil || ms - last >= LIQUID_FRAME_IDLE_MS) {
        last = ms;
        render(now());
      }
      frame = requestAnimationFrame(tick);
    }
    function loop() {
      if (!frame && visible && !still && !lost && ready)
        frame = requestAnimationFrame(tick);
    }

    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      loop();
    });
    observer.observe(root);
    const sizeObserver = new ResizeObserver(resize);
    sizeObserver.observe(root);
    // Cut-out letters need the web font: redraw them once it is loaded.
    let alive = true;
    if (cutRef) {
      document.fonts?.ready.then(() => {
        if (alive) rebuild();
      });
    }
    // Theme switch: new colours, redraw at once.
    const themeObserver = new MutationObserver(() => {
      readPalette();
      render(still ? 0 : now());
    });
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ["class"],
    });
    const onLost = (event) => {
      event.preventDefault();
      lost = true;
      root.classList.remove("liquid-gl");
    };
    canvas.addEventListener("webglcontextlost", onLost);
    const onClick = (event) => {
      if (still || lost || !visible) return;
      // Selecting text is not a click on the metal.
      if (String(window.getSelection?.() || "").length) return;
      const t = now();
      metal.hit(
        canvas.getBoundingClientRect(),
        event.clientX,
        event.clientY,
        t,
      );
      busyUntil = t + metal.hitDuration;
      loop();
    };
    let lastHover = -10;
    const onEnter = (event) => {
      if (event.pointerType !== "mouse" || now() - lastHover < 0.8) return;
      lastHover = now();
      onClick(event);
    };
    const hitEvent = tuning?.hitOn === "hover" ? "pointerenter" : "click";
    const hitHandler = hitEvent === "click" ? onClick : onEnter;
    root.addEventListener(hitEvent, hitHandler);

    return () => {
      alive = false;
      observer.disconnect();
      sizeObserver.disconnect();
      themeObserver.disconnect();
      canvas.removeEventListener("webglcontextlost", onLost);
      root.removeEventListener(hitEvent, hitHandler);
      clearTimeout(resizeTimer);
      cancelAnimationFrame(building);
      if (frame) cancelAnimationFrame(frame);
      root.classList.remove("liquid-gl");
      metal.dispose();
    };
  }
}
