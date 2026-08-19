// Máquina de estados. Una sola, parametrizada por ejercicio.
// Trabaja sobre "esfuerzo" normalizado 0..1, donde 1 es el extremo del movimiento
// (el fondo de la sentadilla, el bloqueo del hip thrust). Así el mismo código
// sirve para ejercicios que van en direcciones opuestas.

import type { Signals } from "./signals.ts";

export type State = "FUERA" | "LISTO" | "BAJADA" | "FONDO" | "SUBIDA" | "SOSTIENE";

/** Umbrales del gate de visibilidad, compartidos por los dos tipos de ejercicio.
 *  Schmitt: abre en `visMin` y no cierra hasta `visDrop`, más abajo. Un cierre
 *  más corto que `graceMs` congela la máquina en vez de abortar la repetición:
 *  perder de vista un tobillo por tres cuadros no es dejar de hacer la sentadilla. */
export interface GateConfig {
  visMin: number;
  visDrop: number;
  graceMs: number;
}

export interface RepConfig extends GateConfig {
  kind: "reps";
  signal: (s: Signals) => number;
  effort?: (s: Signals) => number;  // si viene, reemplaza a signal+calib
  calib?: { zero: number; one: number };
  enter: number;      // esfuerzo para considerar que llegó al extremo
  exit: number;       // esfuerzo para considerar que volvió al reposo
  hyst: number;       // histéresis al salir del extremo
  start: number;      // esfuerzo que dispara el inicio de una repetición
  minROM: number;     // esfuerzo máximo mínimo para que cuente
  minMs: number; maxMs: number;
}

export interface HoldConfig extends GateConfig {
  kind: "hold";
  predicate: (s: Signals) => boolean;
  onMs: number;   // cuánto hay que sostener la posición para arrancar el reloj
  offMs: number;  // cuánto hay que perderla para pararlo
  minHoldMs: number; // holds más cortos que esto son ruido de entrar/salir de posición
}

export type Config = RepConfig | HoldConfig;

export interface Rep {
  n: number; tStart: number; tEnd: number; durMs: number; maxEffort: number;
  minTorso: number; maxTorso: number; maxValgus: number; maxAsym: number;
}
export interface Hold { n: number; tStart: number; tEnd: number; durMs: number; }

export interface Tick {
  i: number; t: number; state: State; effort: number; vis: number;
  gate: boolean; reps: number; holdMs: number; event?: string;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export class Machine {
  cfg: Config;
  state: State = "FUERA";
  reps: Rep[] = [];
  holds: Hold[] = [];
  partials = 0;
  discarded = 0;
  private cur: { t0: number; max: number; minTorso: number; maxTorso: number; maxValgus: number; maxAsym: number } | null = null;
  private holdT0 = NaN;
  private gateOpen = false;
  private closedSince = NaN;
  private onSince = NaN; private offSince = NaN;
  private accMs = 0;

  constructor(cfg: Config) { this.cfg = cfg; }

  private effort(s: Signals): number {
    if (this.cfg.kind !== "reps") return 0;
    if (this.cfg.effort) return this.cfg.effort(s);
    const raw = this.cfg.signal(s);
    if (!Number.isFinite(raw) || !this.cfg.calib) return NaN;
    const { zero, one } = this.cfg.calib;
    return clamp01((raw - zero) / (one - zero));
  }

  step(s: Signals): Tick {
    // Schmitt sobre la visibilidad: abre alto, cierra bajo.
    const raw = s.ok && (this.gateOpen ? s.vis >= this.cfg.visDrop : s.vis >= this.cfg.visMin);
    this.gateOpen = raw;
    const effort = this.effort(s);
    let event: string | undefined;

    if (!raw) {
      if (Number.isNaN(this.closedSince)) this.closedSince = s.t;
      // Cierre corto: se congela la máquina, la repetición en curso sobrevive.
      if (s.t - this.closedSince < this.cfg.graceMs && this.state !== "FUERA") {
        return { i: s.i, t: s.t, state: this.state, effort: NaN, vis: s.vis, gate: false,
                 reps: this.reps.length, holdMs: this.accMs, event: "congelada" };
      }
      if (this.state !== "FUERA" && this.cur) { this.partials++; event = "abortada:fuera"; }
      this.cur = null;
      this.closeHold(s.t);
      this.state = "FUERA";
      return { i: s.i, t: s.t, state: this.state, effort: NaN, vis: s.vis, gate: false, reps: this.reps.length, holdMs: this.accMs, event };
    }
    this.closedSince = NaN;
    const gate = true;

    if (this.cfg.kind === "hold") {
      event = this.stepHold(s);
      return { i: s.i, t: s.t, state: this.state, effort: this.state === "SOSTIENE" ? 1 : 0, vis: s.vis, gate, reps: 0, holdMs: this.accMs, event };
    }

    const c = this.cfg;
    const track = () => {
      if (!this.cur) return;
      this.cur.max = Math.max(this.cur.max, effort);
      if (Number.isFinite(s.torso)) {
        this.cur.minTorso = Math.min(this.cur.minTorso, s.torso);
        this.cur.maxTorso = Math.max(this.cur.maxTorso, s.torso);
      }
      const val = Math.max(s.valgusL, s.valgusR);
      if (Number.isFinite(val)) this.cur.maxValgus = Math.max(this.cur.maxValgus, val);
      if (Number.isFinite(s.asym)) this.cur.maxAsym = Math.max(this.cur.maxAsym, s.asym);
    };

    switch (this.state) {
      case "FUERA":
        this.state = effort <= c.exit ? "LISTO" : "FUERA";
        break;
      case "LISTO":
        if (Number.isFinite(effort) && effort > c.start) {
          this.state = "BAJADA";
          this.cur = { t0: s.t, max: effort, minTorso: Infinity, maxTorso: -Infinity, maxValgus: -Infinity, maxAsym: 0 };
          event = "inicio";
        }
        break;
      case "BAJADA":
        track();
        if (effort >= c.enter) this.state = "FONDO";
        else if (effort <= c.exit) { this.partials++; this.cur = null; this.state = "LISTO"; event = "parcial"; }
        break;
      case "FONDO":
        track();
        if (effort < c.enter - c.hyst) this.state = "SUBIDA";
        break;
      case "SUBIDA":
        track();
        if (effort <= c.exit) {
          const cur = this.cur!;
          const dur = s.t - cur.t0;
          if (cur.max >= c.minROM && dur >= c.minMs && dur <= c.maxMs) {
            this.reps.push({
              n: this.reps.length + 1, tStart: cur.t0, tEnd: s.t, durMs: dur, maxEffort: cur.max,
              minTorso: cur.minTorso, maxTorso: cur.maxTorso,
              maxValgus: cur.maxValgus, maxAsym: cur.maxAsym,
            });
            event = "rep";
          } else { this.partials++; event = "descartada"; }
          this.cur = null;
          this.state = "LISTO";
        } else if (effort >= c.enter) this.state = "FONDO";
        break;
    }
    return { i: s.i, t: s.t, state: this.state, effort, vis: s.vis, gate, reps: this.reps.length, holdMs: this.accMs, event };
  }

  private stepHold(s: Signals): string | undefined {
    const c = this.cfg as HoldConfig;
    const good = c.predicate(s);
    if (good) {
      this.offSince = NaN;
      if (Number.isNaN(this.onSince)) this.onSince = s.t;
      if (this.state !== "SOSTIENE" && s.t - this.onSince >= c.onMs) {
        this.state = "SOSTIENE";
        this.holdT0 = this.onSince;
        return "sostiene:inicio";
      }
      if (this.state === "SOSTIENE") this.accMs = this.holdSum() + (s.t - this.holdT0);
      else this.state = "LISTO";
    } else {
      this.onSince = NaN;
      if (Number.isNaN(this.offSince)) this.offSince = s.t;
      if (this.state === "SOSTIENE" && s.t - this.offSince >= c.offMs) {
        this.closeHold(this.offSince);
        this.state = "LISTO";
        return "sostiene:fin";
      }
      if (this.state === "SOSTIENE") this.accMs = this.holdSum() + (s.t - this.holdT0);
      else this.state = "LISTO";
    }
    return undefined;
  }

  private holdSum(): number { return this.holds.reduce((a, h) => a + h.durMs, 0); }

  private closeHold(t: number) {
    if (this.state === "SOSTIENE" && Number.isFinite(this.holdT0)) {
      const dur = t - this.holdT0;
      const min = (this.cfg as HoldConfig).minHoldMs ?? 0;
      if (dur >= min) this.holds.push({ n: this.holds.length + 1, tStart: this.holdT0, tEnd: t, durMs: dur });
      else if (dur > 0) this.discarded++;
      this.accMs = this.holdSum();
    }
    this.holdT0 = NaN; this.onSince = NaN; this.offSince = NaN;
  }

  finish(t: number) { this.closeHold(t); }
}
