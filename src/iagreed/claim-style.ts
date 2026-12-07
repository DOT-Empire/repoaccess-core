// SPDX-License-Identifier: AGPL-3.0-or-later
// Added by DOT-Empire on 2026-12-06: the IAGREED Plugin claim pages' stylesheet, in the sales page's look.

// The sales page's tokens and fonts, from DOT-Empire's plugin-funnels-web at 69fd5bae, and the claim
// pages mockup's styles drawn from them. Every font and picture is served by this worker, so the page
// requests nothing from another host.
export const FONT_FILES = [
  'Fraunces-Variable.woff2',
  'AtkinsonHyperlegibleNext-Variable.woff2',
  'AtkinsonHyperlegibleMono-Variable.woff2',
  'ShantellSans-Variable.woff2',
] as const

export const fontPath = (file: (typeof FONT_FILES)[number]) =>
  `/iagreed/fonts/${file}`

const fontFace = (
  family: string,
  file: (typeof FONT_FILES)[number],
  weights: string,
) =>
  `@font-face{font-family:"${family}";src:url("${fontPath(file)}") format("woff2");font-weight:${weights};font-style:normal;font-display:swap}`

const HIGHLIGHTER =
  'url("data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 200 40%22 preserveAspectRatio=%22none%22%3E%3Cpath d=%22M3 9 Q 30 3 70 6 T 140 5 T 198 7 L 196 21 L 199 33 Q 150 38 100 35 T 30 37 T 2 34 L 4 20 Z%22 fill=%22%23ffd43b%22/%3E%3C/svg%3E")'

export const CLAIM_CSS = `
${fontFace('Fraunces', 'Fraunces-Variable.woff2', '100 900')}
${fontFace('Atkinson Hyperlegible Next', 'AtkinsonHyperlegibleNext-Variable.woff2', '200 800')}
${fontFace('Atkinson Hyperlegible Mono', 'AtkinsonHyperlegibleMono-Variable.woff2', '200 800')}
${fontFace('Shantell Sans', 'ShantellSans-Variable.woff2', '300 800')}
:root{
  color-scheme:light;
  --paper:#f7f2eb;--card:#fff;--ink:#1c1510;--ink-soft:rgba(28,21,16,.7);--ink-faint:rgba(28,21,16,.18);
  --orange:#e06528;--orange-edge:#a8430f;--on-orange:#fff;--orange-glow:rgba(168,67,15,.6);
  --green:#24803f;--red:#c8463a;--red-wash:#fbe9e6;--paper-yellow:#fff8d9;--lightning:#ffd43b;--tin:#dcd9d3;
  --font-head:"Fraunces",Georgia,"Times New Roman",serif;
  --font-body:"Atkinson Hyperlegible Next",system-ui,-apple-system,"Segoe UI",sans-serif;
  --font-mono:"Atkinson Hyperlegible Mono",ui-monospace,Consolas,monospace;
  --font-hand:"Shantell Sans","Comic Sans MS",cursive;
  --highlighter:${HIGHLIGHTER};
}
*{box-sizing:border-box}
html,body{margin:0}
body{min-height:100vh;display:flex;flex-direction:column;background:var(--paper);color:var(--ink);font-family:var(--font-body);font-size:17px;line-height:1.5}
a:focus-visible,button:focus-visible{outline:3px solid var(--ink);outline-offset:3px}

.topbar{display:flex;align-items:center;gap:10px;padding:14px 28px;border-bottom:2px solid var(--ink)}
.logo{display:block;width:132px;height:auto;overflow:visible;color:var(--ink);flex:none}
.logo rect,.logo path{fill:none;stroke:currentColor}
.logo text{fill:currentColor}
.logo .word{font-family:var(--font-body);font-weight:800}
.logo .word .i{fill:var(--orange)}
.logo .label{font-family:var(--font-mono);font-weight:700}
.tag{font-weight:600;font-size:13px;color:var(--ink-soft);letter-spacing:.14em;text-transform:uppercase;margin-left:6px}
.step{margin-left:auto;font-family:var(--font-hand);font-weight:700;font-size:14px;background:var(--paper-yellow);border:1.5px solid var(--ink);border-radius:999px;padding:3px 12px;white-space:nowrap}

main{flex:1;width:100%;max-width:1180px;margin:0 auto}
.main{display:grid;grid-template-columns:minmax(0,470px) minmax(0,1fr);gap:28px;align-items:center;padding:40px 36px 34px;min-height:560px}
.card{background:var(--card);border:2px solid var(--ink);border-radius:18px;box-shadow:7px 7px 0 var(--ink);padding:30px 30px 28px}
.eyebrow{font-weight:800;font-size:13px;letter-spacing:.16em;text-transform:uppercase;color:var(--orange-edge);margin:0 0 8px}
.eyebrow.ok{color:var(--green)}
.eyebrow.broke{color:var(--red)}
.card h1{font-family:var(--font-head);font-weight:560;font-size:34px;line-height:1.08;letter-spacing:-.012em;margin:0 0 14px}
.card h1 strong{font-weight:900}
.card p{margin:0 0 12px}
.hl{background:var(--highlighter) center/100% 100% no-repeat;padding:.06em .22em;margin:0 -.1em}
.card label{display:block;font-weight:750;margin:18px 0 6px}
.card input{width:100%;font:inherit;font-family:var(--font-mono);font-size:18px;padding:13px 14px;border:2px solid var(--ink);border-radius:10px;background:var(--card);color:var(--ink)}
.card input::placeholder{color:var(--ink-soft)}
.card input:focus{outline:3px solid var(--ink);outline-offset:3px}
.card input[aria-invalid="true"]{border-color:var(--red)}
.hint{font-size:14.5px;color:var(--ink-soft)}
.card .hint{margin-top:8px}
.card .btn + .hint{margin-top:18px}
.card .btn + .list{margin-top:24px}
.card > :last-child{margin-bottom:0}
.card a{color:var(--ink);text-decoration-thickness:2px;text-underline-offset:3px}
.btn{display:flex;width:100%;align-items:center;justify-content:center;gap:.4em;margin-top:18px;min-height:62px;padding:12px 22px;border:0;border-radius:14px;background:var(--orange);color:var(--on-orange);font:inherit;font-weight:800;font-size:21px;line-height:1.15;text-align:center;text-decoration:none;cursor:pointer;box-shadow:0 6px 0 var(--orange-edge),0 20px 30px -12px var(--orange-glow);transition:transform .13s,box-shadow .13s}
.btn:hover{transform:translateY(2px);box-shadow:0 4px 0 var(--orange-edge),0 14px 24px -12px var(--orange-glow)}
.btn:active{transform:translateY(5px);box-shadow:0 1px 0 var(--orange-edge),0 8px 16px -12px var(--orange-glow)}
.btn:disabled{cursor:progress;transform:translateY(3px);box-shadow:0 3px 0 var(--orange-edge)}
.card a.btn{color:var(--on-orange);text-decoration:none}
.btn-quiet{display:block;width:100%;margin-top:12px;padding:11px;border:2px solid var(--ink);border-radius:12px;background:transparent;font:inherit;font-weight:700;font-size:16px;color:var(--ink);cursor:pointer;text-align:center}
.btn-quiet:hover{background:var(--paper-yellow)}
.spinner{display:inline-block;width:.9em;height:.9em;border:3px solid currentColor;border-right-color:transparent;border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.handle{font-family:var(--font-mono);font-weight:700;background:var(--paper-yellow);border:1.5px solid var(--ink);border-radius:6px;padding:1px 7px;overflow-wrap:anywhere}
h1 .handle{font-size:.7em;vertical-align:middle}
.profile{border:2px dashed var(--ink);border-radius:12px;padding:12px 14px;margin:14px 0;background:var(--card)}
.profile a{font-weight:700;overflow-wrap:anywhere}
.warn{background:var(--paper-yellow);border-left:5px solid var(--lightning);border-radius:8px;padding:10px 14px;font-size:15px;margin:12px 0}
.bad{background:var(--red-wash);border-left:5px solid var(--red);border-radius:8px;padding:10px 14px;font-size:15px;margin:12px 0}
.list{margin:6px 0 4px;padding:0;list-style:none}
.list.small{font-size:15px}
.list li{position:relative;padding-left:30px;margin:10px 0}
.list li::before{content:"";position:absolute;left:4px;top:.45em;width:13px;height:13px;border:2px solid var(--ink);border-radius:50%;background:var(--paper-yellow)}
.next{margin-top:18px;padding-top:14px;border-top:2px dashed var(--ink-faint);font-size:15.5px}
.card p.next{margin-bottom:0}
.dots{display:flex;gap:8px;margin:16px 0 6px}
.dots span{width:14px;height:14px;border-radius:50%;background:var(--orange);border:2px solid var(--ink);animation:bob 1.1s infinite ease-in-out}
.dots span:nth-child(2){animation-delay:.15s}
.dots span:nth-child(3){animation-delay:.3s}
@keyframes bob{0%,80%,100%{transform:translateY(0);opacity:.45}40%{transform:translateY(-8px);opacity:1}}

/* Core's poll script reveals the taking-longer screen by clearing its inline display:none, and from
   then on it takes the place of the setting-up screen that follows it. */
#bytxn-slow:not([style*="none"]) + .main{display:none}

.stage{position:relative;padding-top:64px}
.scene{display:block;width:100%;height:auto;mix-blend-mode:multiply;filter:brightness(1.04) contrast(1.05);border-bottom:2px solid var(--ink-faint)}
.bubble{position:absolute;max-width:240px;background:var(--card);border:2.5px solid var(--ink);border-radius:20px;padding:11px 16px;font-family:var(--font-hand);font-weight:600;font-size:17.5px;line-height:1.28;box-shadow:6px 6px 0 var(--ink);z-index:2}
.bubble strong{font-weight:800}
.bubble::after{content:"";position:absolute;bottom:-15px;width:22px;height:16px;background:var(--card);border:2.5px solid var(--ink);border-top:0;border-left:0;transform:skewX(-30deg);clip-path:polygon(0 0,100% 0,100% 100%)}
.bubble.g{top:0;left:24%;transform:rotate(-2deg);background:var(--tin)}
.bubble.g::after{left:22px;background:var(--tin);transform:skewX(30deg);clip-path:polygon(0 0,100% 0,0 100%);border-right:0;border-left:2.5px solid var(--ink)}
.bubble.m{top:22%;right:0;transform:rotate(2deg)}
.bubble.m::after{right:60px}

.foot{border-top:2px solid var(--ink);padding:14px 28px;font-size:14.5px;display:flex;flex-wrap:wrap;gap:6px 18px;justify-content:space-between;color:var(--ink-soft)}
.foot a{color:var(--ink);font-weight:700;overflow-wrap:anywhere}

@media (max-width:760px){
  .topbar{padding:12px 16px}
  .tag{display:none}
  .logo{width:104px}
  .step{font-size:13px;padding:2px 10px}
  .main{grid-template-columns:minmax(0,1fr);padding:16px 16px 26px;gap:14px;min-height:0}
  .stage{padding-top:44px}
  .bubble{font-size:13.5px;max-width:150px;padding:7px 10px;border-radius:14px;box-shadow:3px 3px 0 var(--ink)}
  .bubble::after{bottom:-12px;width:16px;height:12px}
  .bubble.g{left:22%}
  .bubble.g::after{left:10px}
  .bubble.m{top:18%}
  .bubble.m::after{right:40px}
  .card{padding:22px 18px 20px;box-shadow:5px 5px 0 var(--ink)}
  .card h1{font-size:28px}
  .btn{font-size:19px;min-height:58px}
  .foot{padding:12px 16px;font-size:13.5px}
}

@media (prefers-reduced-motion:reduce){
  .dots span,.spinner{animation:none}
  .dots span{opacity:1}
  .btn{transition:none}
}
`
