export const W01_SCIENTIFIC_FORMULA = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Damped Harmonic Pendulum & Kinematics</title>
  <meta property="og:title" content="Damped Harmonic Motion Interactive Lab" />
  <meta property="og:description" content="Explore pendulum velocity, frequency, and exponential decay formulas." />
  <meta name="theme-color" content="#0ea5e9" />
</head>
<body>
  <nav><span>Home</span><span>Courses</span><span>Sign In</span></nav>
  <article>
    <h1>Damped Harmonic Pendulum</h1>
    <h2>Wave Equation</h2>
    <p>A damped oscillator decays exponentially over time following y = sin(x) * exp(-0.1 * x). Increasing angular frequency shifts the zero crossings.</p>
    <h2>Gravitational Velocity</h2>
    <p>Impact velocity from height h follows v = sqrt(2 * g * h), where g = 9.81 m/s^2 and damping factor k = 0.15.</p>
    <ul>
      <li>Formula: y = sin(2 * x) * exp(-0.15 * x)</li>
      <li>Period T = 2 * PI * sqrt(L / 9.81)</li>
      <li>Energy dissipates proportional to damping coefficient squared</li>
    </ul>
  </article>
  <footer>Copyright 2026 Physics Portal</footer>
</body>
</html>`;

export const W02_MULTI_SECTION_TUTORIAL = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Distributed Consensus Systems Guide</title>
  <meta name="author" content="Ada Lovelace" />
  <link rel="icon" href="/assets/favicon.png" />
</head>
<body>
  <header><nav>Skip to content | Pricing | Docs</nav></header>
  <aside>Related Ads: Buy Cloud Servers Now!</aside>
  <main>
    <h1>Distributed Consensus Systems</h1>
    <h2>1. Leader Election</h2>
    <p>Nodes start as followers and transition to candidates when election timeouts expire without a heartbeat.</p>
    <h3>Randomized Timeouts</h3>
    <p>Jitter between 150ms and 300ms prevents split votes across clusters.</p>
    <h2>2. Log Replication</h2>
    <p>The leader appends client commands to its log and replicates entries via AppendEntries RPCs.</p>
    <h2>3. Safety Invariants</h2>
    <p>Only candidates with up-to-date logs can win an election, preserving committed state.</p>
    <h2>4. Quorum Math</h2>
    <p>A majority quorum of 3 out of 5 nodes tolerates 2 crash failures.</p>
    <h2>5. Snapshots & Compaction</h2>
    <p>Checkpointing state machines bounds log growth on disk.</p>
    <h2>6. Membership Changes</h2>
    <p>Joint consensus transitions safely between old and new cluster configurations.</p>
    <p>References: <a href="/papers/raft.pdf">Raft Paper</a> and <a href="https://example.org/paxos">Paxos Notes</a>.</p>
  </main>
  <footer>Privacy Policy | Terms of Service</footer>
</body>
</html>`;

export const W03_MYTH_VS_FACT_QUIZ = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Space Exploration: Myths vs Facts</title>
</head>
<body>
  <header><nav>Menu | Subscribe | Newsletter</nav></header>
  <article>
    <h1>Space Exploration: Myths vs Facts</h1>
    <h2>Debunking Common Space Misconceptions</h2>
    <p>Myth: Astronauts float in orbit because there is zero gravity in space. Fact: Microgravity occurs because spacecraft are in continuous free-fall around Earth.</p>
    <p>Myth: The Great Wall of China is easily visible from the Moon. Fact: Low Earth orbit astronauts barely spot highways without magnification.</p>
    <p>Myth: Seasons happen because Earth moves closer to the Sun in July. Fact: Seasons result from Earth's 23.5-degree axial tilt.</p>
    <p>Myth: Venus is cooler than Mercury because it is farther from the Sun. Fact: Venus's dense CO2 atmosphere traps heat, reaching 465 C.</p>
    <ul>
      <li>Myth: Sound travels through interstellar vacuum. Fact: Sound requires a medium like air or plasma.</li>
      <li>Myth: The Sun is burning via chemical fire. Fact: Solar energy comes from nuclear fusion of hydrogen into helium.</li>
    </ul>
  </article>
</body>
</html>`;

export const W04_MEDIA_ARTICLE_OG_IMAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Fallback Title</title>
  <meta property="og:title" content="Deep Sea Bioluminescence Expedition" />
  <meta property="og:description" content="Mapping glowing creatures 4000 meters beneath the Pacific." />
  <meta property="og:image" content="/media/abyss-banner.png" />
  <meta name="theme-color" content="#00e5ff" />
  <link rel="icon" href="../icons/submarine.ico" />
  <script>window.__shouldNotRun = true;</script>
  <style>.hidden { display: none; }</style>
</head>
<body>
  <article>
    <h1>Deep Sea Bioluminescence</h1>
    <h2>Twilight Zone Discovery</h2>
    <p>Over 76 percent of deep-sea organisms produce their own light through luciferin-luciferase reactions.</p>
    <img src="/media/jellyfish.jpg" alt="Glowing jellyfish" />
    <h2>Abyssal Adaptation</h2>
    <p>Blue wavelengths near 475nm travel farthest through clear oceanic water.</p>
    <svg viewBox="0 0 10 10"><text>SVG Noise Text</text></svg>
  </article>
</body>
</html>`;

export const W05_RHYTHM_TIMELINE_LIST = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>History of Electronic Beatmaking (128 BPM)</title>
</head>
<body>
  <main>
    <h1>History of Electronic Beatmaking at 128 BPM</h1>
    <h2>Chronological Milestones</h2>
    <ol>
      <li>1977: Early analog sequencers locked studio tape loops to steady 120 BPM pulses.</li>
      <li>1980: Programmable drum machines introduced quantized 16-step pattern grids.</li>
      <li>1988: House and techno producers standardized four-on-the-floor 128 BPM club tempos.</li>
      <li>1995: Digital samplers sliced acoustic breakbeats into tight rhythmic phrases.</li>
      <li>2010: Browser WebAudio synthesizers brought real-time oscillators to every tab.</li>
    </ol>
    <blockquote>"Rhythm is geometry unfolding in time."</blockquote>
    <p>Syncopated hi-hats and sidechained basslines keep listeners locked onto the beat grid.</p>
  </main>
</body>
</html>`;

export const W06_MESSY_BOILERPLATE_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Clean Core With Heavy Noise</title>
  <meta property="og:image" content="javascript:alert('xss-og')" />
  <link rel="icon" href="data:text/html,<script>alert(1)</script>" />
</head>
<body>
  <header>
    <div role="banner">Banner Promo Sign In Nav</div>
    <nav>Nav Link One | Nav Link Two | Cookie Settings</nav>
  </header>
  <div role="navigation">Sidebar Navigation Clutter</div>
  <aside>Sponsored Ad: Click Here Free Prize</aside>
  <noscript>Enable JavaScript Boilerplate</noscript>
  <script>const secretBoilerplate = "SCRIPT_LEAK_TOKEN";</script>
  <style>.ad { color: red; }</style>
  <svg><text>SVG_NOISE_TOKEN</text></svg>
  <article>
    <h1>Photosynthesis Energy Conversion</h1>
    <h2>Light-Dependent Reactions</h2>
    <p>Chloroplasts absorb red and blue photons to split water molecules and synthesize ATP and NADPH.</p>
    <h2>Calvin Cycle Carbon Fixation</h2>
    <p>RuBisCO enzymes fix atmospheric carbon dioxide into three-carbon sugars that fuel plant growth.</p>
    <p>Safe link: <a href="/botany/chloroplast">Chloroplast Diagram</a> and unsafe link: <a href="javascript:alert(1)">XSS Trap</a>.</p>
    <img src="vbscript:msgbox('xss')" alt="bad" />
  </article>
  <div role="contentinfo">Contentinfo Footer Noise</div>
  <footer>Copyright 2026 MegaCorp All Rights Reserved Cookie Settings</footer>
</body>
</html>`;

export const ADVERSARIAL_XSS_HTML = `<!DOCTYPE html>
<html>
<head>
  <title>XSS &amp; &quot;Entity&quot; Test &lt;Safe&gt;</title>
  <meta property="og:image" content="javascript:alert(1)" />
  <link rel="icon" href="data:text/html,<script>alert(1)</script>" />
</head>
<body>
  <article>
    <h1>XSS &amp; Entity Handling &#39;Verified&#39;</h1>
    <p>Legitimate paragraph with &lt;escaped&gt; tags and safe content.</p>
    <a href="javascript:alert(2)">Bad JS Link</a>
    <a href="vbscript:msgbox(1)">Bad VBS Link</a>
    <img src="data:text/html,<svg onload=alert(1)>" />
  </article>
</body>
</html>`;

export const MALFORMED_HTML = `<div><h1>Unclosed Heading<p>First real paragraph inside broken markup<script>alert("xss_script_body")</script><nav>Broken Nav Item</nav><p>Second real paragraph survives cleanly</article></div>`;

export const NESTED_BOILERPLATE_IN_ARTICLE = `<!DOCTYPE html>
<html><body>
  <article>
    <h1>Nested Boilerplate Test</h1>
    <nav>Article Internal Nav Noise</nav>
    <aside>Article Internal Aside Noise</aside>
    <p>Core educational sentence inside article that must be retained.</p>
    <footer>Article Internal Footer Noise</footer>
  </article>
</body></html>`;

export function buildOversizedSpecInput(): { html: string; text: string } {
  const paras: string[] = [];
  for (let i = 0; i < 450; i++) {
    paras.push(
      `<h2>Section ${i + 1}: Concept ${i + 1}</h2><p>Detailed explanation paragraph number ${i + 1} discussing quantum optics, wave interference, diffraction gratings, photon momentum, and harmonic resonance across ${i * 13 + 7} nanometers.</p>`
    );
  }
  const html = `<!DOCTYPE html><html><head><title>Massive Encyclopedia Entry</title></head><body><article><h1>Massive Encyclopedia Entry</h1>${paras.join('\n')}</article></body></html>`;
  const text = paras.map((_, i) => `Section ${i + 1}: Detailed quantum optics concept ${i + 1} with photon momentum ${i * 13 + 7}.`).join('\n');
  return { html, text };
}

export const CORRUPT_PAYLOADS = [
  '',
  '   ',
  '!!!not-valid-lz!!!',
  'playable://open?data=corrupt_payload_123',
  '#data=INVALID@@@',
  '?data=',
];
