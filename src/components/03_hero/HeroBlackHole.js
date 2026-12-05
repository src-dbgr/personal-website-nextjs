import React, { useEffect, useRef } from "react";
import { createBlackHole, INTRO } from "./blackHole";

/**
 * Hero background: a gravitational lens centred behind the
 * logo triangle, slowly breathing (see blackHole.js). Only on wide screens
 * (where the triangle shows, CSS), only while visible, ~30 fps at half
 * resolution;
 * prefers-reduced-motion shows a still frame, without WebGL nothing.
 *
 * A click on the triangle also sends an asteroid at it (asteroid.js,
 * loaded when the triangle is hovered or clicked): on impact the hole
 * closes step by step while it swallows the hero's debris, then erupts
 * with its supernova intro again and the triangle springs out of it.
 * `onRebuild` is called at that moment (the hero's next chapter);
 * `impacts` (1 or 2): how many rocks the next click sends.
 */

const RES = 0.5; // canvas pixels per CSS px
const FRAME_MS = 32;

const HeroBlackHole = ({ onRebuild, impacts = 1 }) => {
  const canvasRef = useRef(null);
  // The latest props (the effect below runs once).
  const rebuildRef = useRef(onRebuild);
  const impactsRef = useRef(impacts);
  useEffect(() => {
    rebuildRef.current = onRebuild;
    impactsRef.current = impacts;
  }, [onRebuild, impacts]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || getComputedStyle(canvas).display === "none")
      return undefined;
    // The hero gets "bh-intro" (the triangle springs out of the supernova)
    // or "bh-nointro" (it just shows), see globals.css.
    const hero = canvas.closest(".hero");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let hole = null;
    try {
      hole = createBlackHole(canvas);
    } catch {
      hole = null;
    }
    hero?.classList.add(hole && !still ? "bh-intro" : "bh-nointro");
    if (!hole) return undefined;

    const isDark = () => document.body.classList.contains("dark-theme");
    const start = performance.now();
    const now = () => (performance.now() - start) / 1000;
    let frame = 0;
    let last = 0;
    let visible = false;
    let anchor = { x: 0, y: 0, size: 250 };
    // Intro start (seconds of now()); null: no intro.
    let introStart = still ? null : 0; // supernova on every page load
    const introAt = (t) => (introStart === null ? INTRO : t - introStart);
    // With the intro the canvas appears at once (the flash is the fade-in).
    if (introStart !== null) canvas.style.transition = "opacity 0.1s";

    const readPalette = () => {
      const style = getComputedStyle(canvas);
      hole.setPalette(
        ["--liquid-c1", "--liquid-c2", "--liquid-c3"].map((name) =>
          style.getPropertyValue(name).trim().split(/\s+/).map(Number),
        ),
      );
    };
    // The hole circles around the triangle's centre (the triangle mounts
    // late and can change, so this runs again every second).
    const locate = () => {
      const box = canvas.getBoundingClientRect();
      // The triangle itself (its SVG, 250 x 250), not #logo_2: that box can
      // be taller than the triangle (min-height 30vh on tall windows).
      const logo = document.querySelector("#logo_2");
      const shape = logo && logo.querySelector(".liquid-logo-svg");
      const t = shape ? shape.getBoundingClientRect() : null;
      anchor =
        t && t.width
          ? {
              // Incentre of the downward triangle (31% from its top edge).
              // The intro scales the logo around this point, so it holds
              // during the animation too.
              x: t.left - box.left + t.width * 0.499,
              y: t.top - box.top + t.height * 0.309,
              // Layout size, not the (possibly scaled) on-screen size.
              size: Math.min(logo.offsetWidth || 250, 250),
            }
          : { x: box.width * 0.72, y: box.height * 0.45, size: 250 };
    };
    const measure = () => {
      const box = canvas.getBoundingClientRect();
      if (!box.width) return;
      locate();
      hole.resize(
        Math.max(1, Math.round(box.width * RES)),
        Math.max(1, Math.round(box.height * RES)),
        RES,
      );
      readPalette();
    };
    // Asteroid impact: the hole flinches, then closes step by step as it
    // swallows the debris (fed: 0..1, from asteroid.js) down to a small
    // point; it comes back with the supernova.
    let impactAt = null;
    let impact2At = null; // the second rock of a double impact
    let fed = 0;
    let shown = 0;
    let twist = 0; // extra turn of the vortex (rad), spins up as it closes
    let twistAt = 0;
    const swell = (t) => {
      if (impactAt === null) return 1;
      const kick = (at) =>
        at === null
          ? 0
          : 0.12 * Math.sin(Math.min(Math.max(0, t - at) / 0.18, 1) * Math.PI);
      const jolt = kick(impactAt) + kick(impact2At);
      shown += (fed - shown) * 0.12;
      twist += Math.min(0.1, Math.max(0, t - twistAt)) * (0.5 + 7 * shown);
      twistAt = t;
      return 1 + jolt - 0.96 * shown;
    };
    const render = (t) => {
      const r = anchor.size;
      // Fixed at the triangle's centre; it only breathes slowly (+-6 %).
      const size = r * 0.4 * (1 + 0.06 * Math.sin(t * 0.25)) * swell(t);
      hole.draw(
        t,
        isDark(),
        anchor.x,
        anchor.y,
        size,
        introAt(t),
        impactAt === null ? -1 : t - impactAt,
        twist,
      );
      canvas.classList.add("is-drawn");
    };
    let located = 0;
    const tick = (ms) => {
      frame = 0;
      if (!visible) return;
      // Every frame during the intro, ~30 fps afterwards.
      if (introAt(now()) < INTRO || ms - last >= FRAME_MS) {
        last = ms;
        if (ms - located > 1000) {
          located = ms;
          locate();
        }
        render(now());
      }
      frame = requestAnimationFrame(tick);
    };
    const loop = () => {
      if (!frame && visible && !still) frame = requestAnimationFrame(tick);
    };

    measure();
    render(still ? 20 : 0);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      loop();
    });
    io.observe(canvas);
    let timer = 0;
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        measure();
        render(still ? 20 : now());
      }, 150);
    });
    ro.observe(canvas);
    const mo = new MutationObserver(() => {
      readPalette();
      render(still ? 20 : now());
    });
    mo.observe(document.body, { attributes: true, attributeFilter: ["class"] });

    // Click on the triangle: asteroid (one at a time; a click during the
    // intro waits for its end). The triangle's own click wave
    // (useLiquidMetal.js) stays as it is. Hovering it loads the module and
    // compiles the shaders ahead, so the first click starts at once.
    let alive = true;
    let busy = false;
    let stopAsteroid = null;
    let waiting = 0;
    const loadAsteroid = () => import("./asteroid");
    // Impact: the camera punches in towards the hole (a quick zoom that
    // settles) and shakes.
    const shake = () => {
      const box = canvas.parentElement;
      const origin = `${anchor.x.toFixed(0)}px ${anchor.y.toFixed(0)}px`;
      const frames = [];
      for (let i = 0; i <= 14; i++) {
        const k = Math.pow(1 - i / 14, 2) * 9;
        const zoom = i === 0 ? 1 : 1 + 0.035 * Math.exp(-(i - 1) * 0.45);
        const dx = ((Math.random() - 0.5) * 2 * k).toFixed(1);
        const dy = ((Math.random() - 0.5) * 2 * k).toFixed(1);
        frames.push({
          transformOrigin: origin,
          transform: `translate(${dx}px, ${dy}px) scale(${zoom.toFixed(4)})`,
        });
      }
      frames[frames.length - 1].transform = "none";
      box?.animate?.(frames, { duration: 700, easing: "linear" });
    };
    const launch = (logo, shape) => {
      waiting = 0;
      loadAsteroid()
        .then(({ launchAsteroid }) => {
          if (!alive) return;
          const style = getComputedStyle(canvas);
          const colour = (name) =>
            style.getPropertyValue(name).trim().split(/\s+/).map(Number);
          stopAsteroid = launchAsteroid({
            container: canvas.parentElement,
            hole: () => anchor,
            dark: isDark,
            colours: [colour("--liquid-c1"), colour("--liquid-c3")],
            onImpact: () => {
              impactAt = now();
              twistAt = impactAt;
              shake();
              loop();
            },
            impacts: impactsRef.current,
            onImpact2: () => {
              impact2At = now();
              shake();
            },
            onFeed: (share) => {
              fed = share;
            },
            onSupernova: () => {
              // The hero shows its next chapter (Hero.js) while the text
              // is still hidden.
              rebuildRef.current?.();
              impactAt = null;
              impact2At = null;
              fed = 0;
              shown = 0;
              twist = 0;
              introStart = now();
              // Restart the triangle's spring out of the flash (globals.css).
              hero?.classList.remove("bh-intro");
              void hero?.offsetWidth;
              hero?.classList.add("bh-intro");
              loop();
            },
            onDone: () => {
              stopAsteroid = null;
              busy = false;
            },
          });
        })
        .catch(() => {
          busy = false;
        });
    };
    const onClick = (event) => {
      if (still || busy || !visible || !event.isTrusted) return;
      const logo = event.target.closest?.("#logo_2");
      const shape = logo?.querySelector(".liquid-logo-svg");
      if (!shape) return;
      busy = true;
      const wait = INTRO - introAt(now());
      if (wait > 0)
        waiting = setTimeout(() => launch(logo, shape), wait * 1000);
      else launch(logo, shape);
    };
    const onHover = (event) => {
      if (still || !event.target.closest?.("#logo_2")) return;
      loadAsteroid()
        .then(({ prewarm }) => alive && prewarm())
        .catch(() => {});
    };
    hero?.addEventListener("pointerover", onHover);
    hero?.addEventListener("click", onClick);

    return () => {
      alive = false;
      clearTimeout(waiting);
      hero?.removeEventListener("click", onClick);
      hero?.removeEventListener("pointerover", onHover);
      stopAsteroid?.();
      hero?.classList.remove("bh-intro", "bh-nointro");
      io.disconnect();
      ro.disconnect();
      mo.disconnect();
      clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
      hole.dispose();
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="hero-blackhole liquid-metal"
      aria-hidden="true"
    />
  );
};

export default HeroBlackHole;
