# Tú puedes

**It means "you can." That's the name, and that's the entire job description.**

This started as rehab equipment. After a major injury, the hard part was never
the training plan — it was believing the plan was survivable. Anyone can write
you a program. Almost nothing helps you believe you'll reach the end of it.

Here is the change, measured on the only subject available at the time:

> I used to believe I'd finish the workout at 95% of the way through it.
> Now I believe it at 5%.

That is not a small improvement to a fitness tracker. It's a different product.
Most training apps are built to tell you what you did. This one is built to tell
you — early, and continuously — that you're going to make it.

<!-- ────────────────────────────────────────────────────────────────────────
     PENDIENTE: el clip va en docs/imgs/tupuedes-reps-loop.gif

     El GIF que hay hoy sale de la sesión del 19-08, que se grabó con el bug de
     §12 del PLAN: 379 cuadros de video contra 710 de landmarks. El esqueleto
     termina ~1 s detrás del cuerpo y se nota. NO publicar así.
    
     Se rehace con material grabado después del cambio de `videoT` en
     app/frontend/recorder.js, que registra el instante de cada cuadro.
     ──────────────────────────────────────────────────────────────────────── -->

## cardio — how hard, right now

<p align="center">
  <img src="docs/imgs/screenshoot-cardio.jpg" width="280"
       alt="Pantalla de cardio: dial analógico marcando 161 bpm, serie 2 de 6, y una barra de progreso de la sesión en 26.9%.">
</p>

Two things, and the screen is built so that neither can be missed from across
the room, mid-set, out of breath, without your glasses.

**How hard you're going right now** — the dial, which is most of the screen.
Not a number you have to interpret: a needle, a colour, and a zone.

**How far into the session you are** — the six segments underneath, one per set,
and the percentage. That second one is the whole trick. A workout you are 26.9%
through is a workout with a visible end, and a visible end is what turns "I hope
I survive this" into "I'm going to finish this." That's the 5%.

There is no history, no chart, no menu. Nothing on that screen invites you to
look away from those two things.

**A heart rate strap is required.** Not "supported" — required. We are not going
to infer your effort from your wrist and then dress the inference up as a
number. If the app is going to tell you that you can, the evidence had better be
real.

## hiit — the clock works you, your heart rate rests you

Not a new module: cardio with a different protocol. The screen, the dial, the
needle and the bar are the same objects, not copies. Three decisions are all
that differ, and they live in `core/cardio/fases.js`.

**The work is timed. The rest is not.** It ends when your pulse drops through a
gate you chose, which is what makes the recovery adjust itself to the shape
you're in today instead of to a number someone printed in a magazine. For
all-out efforts there is a fixed-rest mode instead, because what stops you
repeating a thirty-second sprint isn't your heart, it's the muscle, and it takes
longer.

**Nothing about starting the next interval depends on your pulse.** Your heart
lags behind your effort: in a thirty-second interval it's still climbing when
you're already done. An earlier version waited for the pulse to come back up to
the working zone on its own, and it never did — because you were resting. That
one cost a session to find.

**The safety ceiling is filled in, never applied on its own.** Tanaka
(208 − 0.7 × age), not 220 − age: the spread is about 7 bpm instead of 10-12,
and it doesn't split by sex. The full argument, including why Gulati's
women-specific formula would put the ceiling at 167 bpm for a 44-year-old and
trip on every set of all three recorded sessions, is in `app/frontend/profile.js`.

**The assessment** is eight intervals in three blocks — thirty-four minutes —
armed with one tap from the menu, so there is nothing to remember mid-session.

One asymmetry worth stating: cardio is pinned against 7645 real readings from
recorded sessions. HIIT has no such recording and can't have one yet, so every
one of its tests is synthetic. It runs. It hasn't been checked against reality
doing that thing.

## reps — counting, so that you don't

Experimental, and said plainly: this is out at the edge of what computer vision
can do at this scale — one phone, one tripod, three metres away, nothing sent
anywhere. Form checks are not ready. The counters are.

Counting sounds like the least valuable thing an app could do for you. It's the
opposite. Counting to eight is the only part of a set your body isn't doing —
and it's the part that takes your head away from the parts that matter: depth,
bar path, whether that knee is tracking. Hand the counting to the phone and what
you get back isn't a number. It's your attention.

The second thing it does is quieter. It keeps the set: every rep, timed, and —
if you're wearing the strap — lined up against your heart rate, frame by frame.
The analysis tools don't exist yet. The data starts accumulating now, which is
the only order those two things can happen in.

For reps the strap is recommended rather than required. Without it you get a
count. With it you get a count that knows what it cost you.

## It never leaves your phone

No cloud. No account. No sign-up. The video doesn't go anywhere, because there
is nowhere for it to go.

Pose landmarks are biometric data: they reconstruct your silhouette and your
gait. They are treated exactly like the video — see
[Data and privacy](#data-and-privacy).

## Where this actually is

| | |
|---|---|
| **Works** | Heart rate and session effort. Squat counting — 20 of 21 reps in the first real gym session. Plank timing — 6 of 6 holds. |
| **Runs, unproven** | HIIT and the assessment. Their thresholds come from three recorded cardio sessions; all of their own tests are synthetic. |
| **Doesn't yet** | Hip thrust: MediaPipe takes the squat rack for the leg, so the signal is measuring a different object. Every form check: specified, not implemented. |
| **Never will** | Anything that sounds like diagnosis, rehabilitation advice, or medicine. |

That list is short on purpose, and honest on purpose. An app whose entire premise
is *you can* has no business lying to you about anything else. The engineering,
including everything that didn't work, is in [PLAN.md](PLAN.md).

## Install

Android only, and an alpha. There is no Play Store listing and there isn't going
to be one: the app is published here, as a signed APK on the [releases page][rel].

**What it needs.** Android 7.0 or newer, and a Bluetooth LE heart rate strap —
required for cardio and HIIT, recommended for reps. Reps also wants a tripod and
three metres of room. The camera permission is only ever asked for by reps.

**Once.** Download `tupuedes-<version>.apk` from the latest release and open it.
Android will ask whether to allow installs from whichever app you downloaded it
with; that permission is per-app, and you can take it back afterwards.

**Every time after that.** Install [Obtainium][obt] and add this repository as an
app source:

```
https://github.com/verasativa/tupuedes
```

Obtainium reads the releases here directly — it tells you when there's a new
version and installs it. No store, no repository, no account: nothing sits
between you and the build that came out of CI.

**Checking that an APK is really ours,** which you are welcome to do and which
Android does on your behalf anyway — every release is signed with the same key,
and an update signed with any other one is refused at install time. The
certificate is `CN=Vera Sativa`, fingerprint:

```
SHA-256  42e710547a492762d9fa04825c690333c4761760653fcb701f62ec1cc049bf51
```

```bash
apksigner verify --print-certs tupuedes-2026.8.0.apk
```

[rel]: https://github.com/verasativa/tupuedes/releases/latest
[obt]: https://github.com/ImranR98/Obtainium

---

# For developers

## TODO:

- On reps module, we need a "new" exercise for recording new routines. User can add a name for the exercise, use start and end gestures, see the pose inferences. Obviously, no counts.

## What's in this repo

The app and the offline lab live together, because the only thing that couples
them is `core/` and keeping that in two repos meant keeping it in two places.

```
core/     signals and state machines. ONE implementation, shared.
app/      the app itself — Capacitor, WebView + Android.
lab/      offline pipeline, Python: normalize, extract, render.
tools/    diagnostic probes, Node. Each answers exactly one question.
bench/    measurement rigs — web, threaded, and native Kotlin.
data/     recordings and derivatives. Never committed.
fastlane/ store listing — text and screenshots, read by F-Droid and IzzyOnDroid.
models/   MediaPipe .task files. Never committed — the lab downloads these.
          The app has its own, pinned by checksum in app/models.lock.json.
```

**`core/` runs unmodified in both places** — Node in the lab, WebView in the app.
That's what makes the lab's verdict and the phone's verdict the same verdict.

> **Don't edit `app/frontend/core/`.** It's a build artifact. Capacitor bundles
> `frontend/` wholesale into the Android assets, so the files have to physically
> exist there, and `npm run core` copies them in from `core/`. It's gitignored,
> and anything you write there is gone on the next sync. Edit `core/`.

## What breaks first

Two traps, both of which have cost real time:

**Node.** `~/Repositories/.mise.toml` pins node 20 for everything beneath it.
The Capacitor CLI requires >=22 and dies with `The Capacitor CLI requires
NodeJS >=22.0.0` before doing anything; the probes in `tools/` are `.ts` that
node runs with no build step, which needs 23.6+. This repo's own `.mise.toml`
pins 25 and wins. If mise's directory hook doesn't fire — a script, a one-shot
shell — use `mise exec -- <command>`.

**The JDK.** Node has a floor, the JDK has a ceiling. `JAVA_HOME` is pinned to
21 inside the `app/package.json` scripts, not left to whatever `java` resolves
to.

## Running the app

```bash
cd app && npm install && npm run android:install
```

That syncs the web assets, copies `core/` in, downloads the pose models, stamps
the version, builds the APK and installs it over adb. `app/NOTES.md` has the
rest: the backend, serving the frontend to a browser, and the design reasoning
behind cardio.

**Versions are dated, not semantic.** `year.month.increment`, the way Home
Assistant does it: `2026.8.0` is the first release of August 2026, `2026.8.1`
the second, and the counter resets each month. The only field you edit by hand
is `canal` in `app/version.json` — the product tag, today `Alpha`. Everything
else is generated:

```bash
cd app && npm run version:bump
```

That computes the next number, rewrites `version.json` and `frontend/version.js`,
and prints the tag to cut. `android/app/build.gradle` reads `version.json`
directly, so `versionCode` (`20260800` — `YYYYMMNN`, monotonic) and `versionName`
can't drift from what the app shows in its About screen. In CI the whole thing —
bump, tag, signed APK, GitHub Release — is the `release` workflow, triggered by
hand because "this is ready for someone to install" is a judgement call.

**The `.task` models aren't committed here either.** `npm run models` downloads
`lite` and `full` into `app/frontend/models/` and checks each one's sha256
against `app/models.lock.json`. If a checksum stops matching the build fails
loudly instead of quietly shipping a different model. `heavy` isn't among them:
it cost double the per-frame latency and the phone never chose it, so its 30 MB
left the package. The lab still uses it.

## Running the lab

**Requirements** — Node 25 (pinned by `.mise.toml`), Python 3.11+, and ffmpeg
for normalizing and annotating video.

```bash
npm install
pip install mediapipe opencv-python
```

**Models.** The `.task` files aren't versioned. Download all three from the
[official Pose Landmarker page][mp] into `models/`:

```
models/pose_landmarker_lite.task
models/pose_landmarker_full.task
models/pose_landmarker_heavy.task
```

Two tiers on purpose: live, whatever the phone can sustain; offline, `heavy`.
The lab has no latency budget. The phone does.

[mp]: https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker

**The pipeline.**

```
raw video → normalized → landmarks → signals → state machine → events → annotated video
```

Put your footage in `data/raw/` and run:

```bash
python3 lab/normalize.py          # data/raw/       -> data/normalized/
python3 lab/extract.py            # data/normalized -> data/landmarks/
node tools/run.ts                 # data/landmarks  -> data/states/
python3 lab/render.py             # annotated video in data/annotated/
```

**The probes.** Each one answers a single question: `diag.ts` (why the
visibility gate closes), `noise.ts` (how much of the noise is the model and how
much is the framing), `fpstest.ts` (how many fps counting actually needs),
`gateflicker.ts` (gate chatter), `gestos.ts` (false positives on the start
gesture), `sesion.ts` (why a given set counted what it counted), and `costo.ts`
(what `core/` costs per frame, for when someone proposes porting it for
performance).

**The prototype on the phone.** `bench/vendor/` and `bench/models/` are ignored
and filled from what you already downloaded:

```bash
mkdir -p bench/vendor bench/models
cp -r node_modules/@mediapipe/tasks-vision/vision_bundle.mjs node_modules/@mediapipe/tasks-vision/wasm bench/vendor/
cp models/*.task bench/models/
```

With a cable, which is simplest because `adb reverse` makes the phone see the
page as `localhost` and that already counts as a secure context for
`getUserMedia`:

```bash
python3 bench/serve.py --http
adb reverse tcp:8099 tcp:8099
```

Without a cable, `python3 bench/serve.py` generates a self-signed certificate
and serves over HTTPS on the LAN. The phone will warn you once.

## Recording protocol

What determines data quality is not the model, it's the framing. Between a
well-framed video and a badly-framed one there is a factor of almost 20 in
usable data.

- Tripod at ~1.5 m, person at ~3–3.5 m.
- Whole body, with margin **at the bottom of the movement** — that's when you
  take up the most space.
- Squat: side view for depth and torso, front view for valgus.
- Hip thrust from the side, far back, knee and shoulder in frame.
- Plank from the side, landscape, and with the tripod **raised above hip
  height**. At 1.5 m the camera sits level with a body lying on the floor, so
  the near arm hides the torso and the hip line has almost no vertical spread
  to measure. Raise it and look slightly down.
- Two markers per session, one on the bar and one static on the floor: they give
  the lab true vertical and real scale (see §11 of PLAN.md).
- Arms overhead for 1.5 s to open the set, arms crossed to close it.
- Start and finish each set out of position.

## Data and privacy

**There is no one's data in this repo, and there never will be.**

Recorded sessions contain video of whoever is training plus pose landmarks. The
landmarks are biometric: they reconstruct a person's silhouette and gait, so
they're treated exactly like the video. `data/raw/`, `data/sesiones/` and every
derivative are gitignored, and the git history was purged of what had leaked in
before.

The raw lab footage now lives in `data/raw/` inside the working tree, so that
ignore rule is the only thing standing between it and a commit. Treat it as
load-bearing.

If you contribute, don't attach recordings. To report a counting problem, the
output of `tools/sesion.ts` is enough — it's aggregate numbers.

## License

GPL-3.0-only. See [LICENSE](LICENSE).
