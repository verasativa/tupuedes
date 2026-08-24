"use strict";

/**
 * Pila de pantallas.
 *
 * Antes de esto la navegación era `showScreen(id)`: apagar todas, prender una.
 * Sin pila no hay "atrás", así que cada pantalla se inventó su propia salida —
 * un link "← Módulos" en unas, un botón dentro de un panel en reps, nada en el
 * entrenamiento — y el botón físico de Android cerraba la app a mitad de serie.
 *
 * Acá hay una sola puerta. Todo lo que saca de una pantalla pasa por `back()`:
 * el ‹ de la barra, el botón del teléfono, el gesto de brazos cruzados. Eso es
 * lo que hace que las guardas sirvan: `leave` corre siempre que la pantalla se
 * saca de la pila, venga la salida de donde venga, y no sólo cuando apretaste
 * el botón que el autor recordó conectar.
 *
 *   Nav.go(id)                  apila
 *   Nav.go(id, {replace:true})  reemplaza la de arriba — pasos de asistente
 *   Nav.go(id, {reset:true})    deja la pila en [home, id]
 *   Nav.back()                  saca la de arriba
 *   Nav.home()                  vuelve al fondo
 *
 *   Nav.on(id, { title, bar, enter, leave, guard })
 *
 *     title  lo que muestra la barra superior
 *     bar    false en pantalla completa (el home y reps se dibujan solos)
 *     enter  al quedar visible
 *     leave  al salir de la pila — no al quedar tapada por un push
 *     guard  devuelve false (o promesa que resuelve false) para no dejar salir
 *
 * `leave` puede devolver el id de otra pantalla para desviar la salida: reps lo
 * usa para que al salir aterrices en el resumen de lo que acabas de grabar en
 * vez de en el home. Es un desvío y no un `go` desde dentro del hook porque
 * durante una transición no se puede empezar otra.
 */
const Nav = (() => {
  const ROOT = "screen-home";
  const stack = [ROOT];
  const hooks = new Map();
  // Las transiciones son asíncronas (leave cierra la cámara y la sesión de
  // reps). Sin esto, dos toques seguidos corren dos transiciones cruzadas.
  let moving = false;

  const isNative = Boolean(window.Capacitor?.isNativePlatform?.());
  const cfg = (id) => hooks.get(id) || {};
  const top = () => stack[stack.length - 1];

  function paint() {
    const id = top();
    for (const el of document.querySelectorAll(".screen")) {
      el.classList.toggle("active", el.id === id);
    }
    const bar = document.getElementById("appbar");
    if (!bar) return;
    const c = cfg(id);
    const show = c.bar !== false && stack.length > 1;
    bar.hidden = !show;
    document.body.classList.toggle("has-bar", show);
    if (show) {
      document.getElementById("appbar-title").textContent = c.title || "";
    }
    // Quien tenga algo que poner en la barra se entera acá. nav.js no sabe qué
    // es un sensor y no tiene por qué saberlo.
    document.dispatchEvent(new CustomEvent("nav:paint", { detail: { id, bar: show } }));
  }

  async function run(fn) {
    return (await value(fn)) !== false;
  }

  async function value(fn) {
    if (typeof fn !== "function") return undefined;
    try {
      return await fn();
    } catch (err) {
      // Una guarda que revienta no puede dejarte encerrada en la pantalla.
      console.error("Nav: hook falló", err);
      return undefined;
    }
  }

  /** Saca ids de la pila corriendo su `leave`, del tope hacia abajo. */
  async function drop(ids) {
    for (const id of ids) await run(cfg(id).leave);
  }

  async function go(id, { replace = false, reset = false } = {}) {
    if (moving || id === top()) return false;
    if (!document.getElementById(id)) {
      console.error("Nav: no existe " + id);
      return false;
    }
    moving = true;
    try {
      if (reset) {
        await drop(stack.slice(1).reverse());
        stack.length = 1;
      } else if (replace) {
        await drop([stack.pop()]);
      }
      stack.push(id);
      paint();
      await run(cfg(id).enter);
      return true;
    } finally {
      moving = false;
    }
  }

  async function back() {
    if (moving || stack.length <= 1) return false;
    moving = true;
    try {
      const id = top();
      if (!(await run(cfg(id).guard))) return false;
      const desvio = await value(cfg(id).leave);
      stack.pop();
      if (typeof desvio === "string" && document.getElementById(desvio)) {
        stack.push(desvio);
      }
      paint();
      await run(cfg(top()).enter);
      return true;
    } finally {
      moving = false;
    }
  }

  async function home() {
    while (stack.length > 1) {
      if (!(await back())) return false;
    }
    return true;
  }

  /* --- El botón atrás del teléfono ---------------------------------- *
   *
   * Capacitor 8 no trae ningún manejo propio: sin un listener del plugin App,
   * atrás cierra la Activity. Por eso hasta ahora se salía de la app a mitad
   * de serie. En el fondo de la pila sí queremos salir, pero decidiéndolo.
   */
  function wire() {
    document.getElementById("appbar-back")?.addEventListener("click", () => back());

    const App = window.Capacitor?.Plugins?.App;
    if (App?.addListener) {
      App.addListener("backButton", () => {
        if (stack.length > 1) back();
        else App.exitApp();
      });
    }

    // En web el equivalente es el botón atrás del navegador. En vez de espejar
    // la pila en el historial —que se desincroniza con `reset`— mantenemos una
    // sola entrada centinela: el botón la consume, nos avisa, y la reponemos.
    // Estando en el home no la reponemos, y el navegador se va de verdad.
    if (!isNative) {
      history.pushState({ nav: true }, "");
      window.addEventListener("popstate", () => {
        if (stack.length > 1) {
          history.pushState({ nav: true }, "");
          back();
        }
      });
    }
  }

  return {
    go,
    back,
    home,
    /** El id de abajo del tope. Es lo que distingue "vengo de Ajustes" de
     *  "vengo del asistente de cardio" sin que nadie tenga que pasar un flag. */
    get under() {
      return stack.length > 1 ? stack[stack.length - 2] : null;
    },
    get current() {
      return top();
    },
    get depth() {
      return stack.length;
    },
    on(id, opts) {
      hooks.set(id, { ...(hooks.get(id) || {}), ...opts });
    },
    /** Repinta la barra sin navegar — para el chip de sensor. */
    refresh: paint,
    start() {
      wire();
      paint();
    },
  };
})();
window.Nav = Nav;
