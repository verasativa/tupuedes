/**
 * Máquina de estados. Una sola, parametrizada por ejercicio.
 *
 * Trabaja sobre "esfuerzo" normalizado 0..1, donde 1 es el extremo del
 * movimiento — el fondo de la sentadilla, el bloqueo del hip thrust. Así el
 * mismo código sirve para ejercicios que van en direcciones opuestas.
 *
 * BAJADA / FONDO / SUBIDA son fases genéricas (ida, extremo, vuelta); cada
 * ejercicio las muestra con el nombre que tienen en ese ejercicio.
 *
 * @typedef {import('./signals.js').Frame} Frame
 * @typedef {"FUERA"|"LISTO"|"BAJADA"|"FONDO"|"SUBIDA"|"SOSTIENE"} State
 */

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

export class Machine {
  constructor(cfg) {
    this.cfg = cfg;
    this.state = /** @type {State} */ ("FUERA");
    this.reps = [];
    this.holds = [];
    this.partials = 0;
    this.discarded = 0;
    this.cur = null;
    this.holdT0 = NaN;
    this.onSince = NaN;
    this.offSince = NaN;
    this.accMs = 0;
    this.gateOpen = false;
    this.closedSince = NaN;
  }

  effort(s) {
    if (this.cfg.kind !== "reps") return 0;
    if (this.cfg.effortOf) return this.cfg.effortOf(s);
    const raw = this.cfg.signal(s);
    if (!Number.isFinite(raw) || !this.cfg.calib) return NaN;
    const { zero, one } = this.cfg.calib;
    return clamp01((raw - zero) / (one - zero));
  }

  step(s) {
    // Se levanta en el cuadro en que el esfuerzo cruza el óptimo, y sólo en ese
    // cuadro: es la señal de logro para el usuario (§13 del plan).
    this.optimoAhora = false;
    // Schmitt sobre la visibilidad: abre alto, cierra bajo. Era el único umbral
    // de la máquina sin histéresis, y con modelos que reparten mejor la
    // confianza el gate parpadeaba y abortaba repeticiones en curso.
    const raw = s.ok && (this.gateOpen ? s.vis >= this.cfg.visDrop : s.vis >= this.cfg.visMin);
    this.gateOpen = raw;
    const effort = this.effort(s);
    let event;

    if (!raw) {
      if (Number.isNaN(this.closedSince)) this.closedSince = s.t;
      // Cierre corto: se congela la máquina y la repetición en curso sobrevive.
      // Perder de vista un tobillo por tres cuadros no es dejar de hacer la sentadilla.
      if (s.t - this.closedSince < this.cfg.graceMs && this.state !== "FUERA") {
        return this.tick(s, false, NaN, "congelada");
      }
      if (this.state !== "FUERA" && this.cur) { this.partials++; event = "abortada:fuera"; }
      this.cur = null;
      this.closeHold(s.t);
      this.state = "FUERA";
      return this.tick(s, false, NaN, event);
    }
    this.closedSince = NaN;

    if (this.cfg.observe) this.cfg.observe(s);

    if (this.cfg.kind === "hold") {
      event = this.stepHold(s);
      return this.tick(s, true, this.state === "SOSTIENE" ? 1 : 0, event);
    }

    const c = this.cfg;
    const track = () => {
      if (!this.cur) return;
      this.cur.max = Math.max(this.cur.max, effort);
      // Al CRUZAR, no al cerrar la repetición: si te quedas abajo y no subes
      // nunca, el aviso tiene que haber llegado igual.
      if (Number.isFinite(c.optimo) && !this.cur.optimo && effort >= c.optimo) {
        this.cur.optimo = true;
        this.optimoAhora = true;
      }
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
        if (Number.isFinite(effort) && effort <= c.exit) this.state = "LISTO";
        break;
      case "LISTO":
        if (Number.isFinite(effort) && effort > c.start) {
          this.state = "BAJADA";
          this.cur = { t0: s.t, max: effort, minTorso: Infinity, maxTorso: -Infinity,
                       maxValgus: -Infinity, maxAsym: 0 };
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
          const cur = this.cur;
          const dur = s.t - cur.t0;
          if (cur.max >= c.minROM && dur >= c.minMs && dur <= c.maxMs) {
            this.reps.push({
              n: this.reps.length + 1, tStart: cur.t0, tEnd: s.t, durMs: dur, maxEffort: cur.max,
              optimo: cur.optimo === true,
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
    return this.tick(s, true, effort, event);
  }

  tick(s, gate, effort, event) {
    return { i: s.i, t: s.t, state: this.state, effort, vis: s.vis, gate,
             reps: this.reps.length, holdMs: this.accMs, event,
             optimo: this.optimoAhora === true };
  }

  stepHold(s) {
    const c = this.cfg;
    if (Number.isFinite(s.lean)) {
      this.maxLean = Math.max(this.maxLean ?? 0, Math.abs(s.lean));
    }
    const good = c.predicate(s);
    if (good) {
      this.offSince = NaN;
      if (Number.isNaN(this.onSince)) this.onSince = s.t;
      if (this.state !== "SOSTIENE" && s.t - this.onSince >= c.onMs) {
        this.state = "SOSTIENE";
        this.holdT0 = this.onSince;
        this.holdOptimo = false;
        return "sostiene:inicio";
      }
      if (this.state === "SOSTIENE") {
        this.accMs = this.holdSum() + (s.t - this.holdT0);
        // El óptimo del sostenido es de tiempo, no de recorrido, pero se avisa
        // igual en cuanto se cruza: es el mismo contrato que en las repeticiones.
        const dur = s.t - this.holdT0;
        if (Number.isFinite(c.optimoMs) && !this.holdOptimo && dur >= c.optimoMs) {
          this.holdOptimo = true;
          this.optimoAhora = true;
        }
      } else this.state = "LISTO";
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

  holdSum() { return this.holds.reduce((a, h) => a + h.durMs, 0); }

  closeHold(t) {
    if (this.state === "SOSTIENE" && Number.isFinite(this.holdT0)) {
      const dur = t - this.holdT0;
      // Holds muy cortos son ruido de entrar y salir de posición, no planchas.
      if (dur >= (this.cfg.minHoldMs ?? 0)) {
        this.holds.push({ n: this.holds.length + 1, tStart: this.holdT0, tEnd: t, durMs: dur,
                          optimo: this.holdOptimo === true });
      } else if (dur > 0) this.discarded++;
      this.accMs = this.holdSum();
    }
    this.holdT0 = NaN; this.onSince = NaN; this.offSince = NaN;
  }

  finish(t) { this.closeHold(t); }
}
