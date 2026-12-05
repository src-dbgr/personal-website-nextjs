import React, { useCallback, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import HeroMountains from "./HeroMountains";
import LiquidWord from "./LiquidWord";
import LiquidButton from "./LiquidButton";
import HeroBlackHole from "./HeroBlackHole";
import LiquidLogo from "./LiquidLogo";

// The hero tells a short story, one chapter per asteroid (HeroBlackHole.js):
// every rebuild out of the supernova shows the next one. Each chapter reads
// as one sentence: the small line leads into the liquid word, then "I BUILD
// IT ...". After the last chapter it starts over with LOOP (SAMUEL again),
// then goes on with chapter 2. The server renders chapter 1. From chapter 2
// the triangle comes back in another shape (heroSymbols.js).
const SAMUEL = (
  <>
    <span>S</span>
    <span>A</span>
    <span>M</span>
    <span>U</span>
    <span>E</span>
    <span>L</span>
  </>
);
const CHAPTERS = [
  {
    intro: "HI, MY NAME IS",
    word: "samuel",
    label: SAMUEL,
    tail: "STUFF",
    lines: [
      "9+ years building",
      "production-grade distributed systems,",
      "architecture and security",
    ],
  },
  {
    intro: "WELL, THAT WAS DRAMATIC. AND YET I'M",
    word: "stillhere",
    symbol: "bands",
    label: "STILL HERE",
    tail: "AGAIN",
    lines: [
      "An asteroid, a black hole, a supernova.",
      "Everything back in place.",
      "I've handled worse in production.",
    ],
  },
  {
    intro: "ONCE IS COINCIDENCE. TWICE IS A",
    word: "pattern",
    symbol: "echo",
    label: "PATTERN",
    tail: "SAFER",
    lines: [
      "Welcome back. Direct hit.",
      "Rebuilding is the easy part.",
      "I fix the cause, not just the crater.",
    ],
  },
  {
    intro: "STEPPING BACK A FEW LIGHT-YEARS FOR THE",
    word: "bigpicture",
    symbol: "facets",
    label: "BIG PICTURE",
    tail: "BY DESIGN",
    long: true,
    lines: [
      "From out here I see the whole system:",
      "where it bends, where it breaks,",
      "and what the next asteroid will hit.",
    ],
  },
  {
    intro: "YOU DON'T GIVE UP. NEITHER DO",
    word: "we",
    symbol: "trio",
    label: "WE",
    tail: "WITH A TEAM",
    long: true,
    lines: [
      "Nobody rebuilds a universe alone.",
      "Good people, a few smart agents",
      "and some patience with asteroids.",
    ],
  },
];
const LOOP = { ...CHAPTERS[0], intro: "HI AGAIN, MY NAME IS STILL" };
const LAST = CHAPTERS.length - 1;

const Hero = () => {
  // step 0..LAST: CHAPTERS, LAST + 1: LOOP. firstPass: the loop not reached
  // yet (only then the triangle hints at the next click).
  const [{ step, firstPass }, setStory] = useState({
    step: 0,
    firstPass: true,
  });
  const chapter = step > LAST ? LOOP : CHAPTERS[step];
  const inStory = step > 0 && step <= LAST;
  // Called while the text is hidden (before it springs back), synchronously,
  // so the debris of the next impact is cut from the new text.
  const nextChapter = useCallback(() => {
    flushSync(() =>
      setStory((s) =>
        s.step > LAST
          ? { step: 1, firstPass: false }
          : { step: s.step + 1, firstPass: s.firstPass },
      ),
    );
  }, []);

  // Story hint (globals.css): from chapter 2 the bar shows the progress; on
  // the first pass the triangle also pings now and then.
  const hint = inStory && firstPass ? " story-hint" : "";

  return (
    <header className="hero">
      <div className="fixed-position">
        {/* Leaving chapter 2 (STILL HERE) the next click sends two rocks:
            twice is a pattern. */}
        <HeroBlackHole onRebuild={nextChapter} impacts={step === 1 ? 2 : 1} />
        <div className="section-center hero-center">
          <article className="hero-info">
            <div className="hero-description-wrapper">
              {inStory ? (
                <div className="underline hero-progress" aria-hidden="true">
                  {CHAPTERS.map((c, i) => (
                    <span key={c.word} className={i <= step ? "is-seen" : ""} />
                  ))}
                </div>
              ) : (
                <div className="underline"></div>
              )}
              <h4>{chapter.intro}</h4>
              <h1 className="big-heading">
                <LiquidWord key={chapter.word} word={chapter.word} stroke={22}>
                  {chapter.label}
                </LiquidWord>
              </h1>
              <h2
                className={`big-heading${chapter.long ? " hero-tail-long" : ""}`}
              >
                I BUILD <LiquidWord word="it">IT</LiquidWord> {chapter.tail}
              </h2>
              <div className="hero-description">
                {chapter.lines.map((line) => (
                  <p className="hero-slogan-line" key={line}>
                    {line}
                  </p>
                ))}
              </div>

              <Link href="/contact">
                <LiquidButton>GET IN TOUCH</LiquidButton>
              </Link>
            </div>
          </article>
          <div className={`hero-img${hint}`}>
            {/* a new symbol needs a new canvas (a lost WebGL context
                cannot be reused) */}
            <LiquidLogo key={chapter.symbol} symbol={chapter.symbol} />
          </div>
        </div>
      </div>
      <HeroMountains />
    </header>
  );
};

export default Hero;
