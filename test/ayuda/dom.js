"use strict";

/**
 * DOM falso, lo mínimo que app.js necesita para correr fuera del navegador.
 *
 * Es andamio, no producción: existe para poder fijar el comportamiento de HOY
 * sin tocar una línea de `app/frontend/`. Cuando la lógica de fases viva en
 * `core/` y se pueda probar sola, este archivo se borra.
 *
 * Lo que sí implementa de verdad, porque hay lógica encima:
 *
 *   children / appendChild / innerHTML = ""   la barra de progreso se arma y
 *                                             se relee segmento por segmento
 *   classList y className                     comparten el mismo conjunto de
 *                                             clases, como en el navegador
 *
 * El resto (setAttribute, style, dataset) acepta y olvida: nadie lee de vuelta.
 * `querySelectorAll` devuelve vacío a propósito — sólo lo usa `Nav.paint` para
 * prender la pantalla visible, y acá no hay nada que mirar.
 */

function crearElemento(etiqueta = "div") {
  const clases = new Set();
  const oyentes = new Map();
  const hijos = [];

  const el = {
    tagName: String(etiqueta).toUpperCase(),
    textContent: "",
    value: "",
    hidden: false,
    disabled: false,
    style: {},
    dataset: {},
    children: hijos,

    classList: {
      add: (...nombres) => nombres.forEach((n) => clases.add(n)),
      remove: (...nombres) => nombres.forEach((n) => clases.delete(n)),
      contains: (n) => clases.has(n),
      toggle(n, forzar) {
        const encendida = forzar === undefined ? !clases.has(n) : Boolean(forzar);
        if (encendida) clases.add(n);
        else clases.delete(n);
        return encendida;
      },
    },

    get className() {
      return [...clases].join(" ");
    },
    set className(valor) {
      clases.clear();
      for (const c of String(valor).split(/\s+/)) if (c) clases.add(c);
    },

    // Sólo interesa el caso que la app usa para vaciar un contenedor antes de
    // rearmarlo. Poner marcado de verdad no cambia ninguna decisión.
    get innerHTML() {
      return "";
    },
    set innerHTML(valor) {
      if (valor === "") hijos.length = 0;
    },

    get firstChild() {
      return hijos[0] ?? null;
    },
    get lastChild() {
      return hijos[hijos.length - 1] ?? null;
    },

    appendChild(hijo) {
      hijos.push(hijo);
      return hijo;
    },
    removeChild(hijo) {
      const i = hijos.indexOf(hijo);
      if (i >= 0) hijos.splice(i, 1);
      return hijo;
    },
    remove() {},
    setAttribute() {},
    getAttribute() {
      return null;
    },
    focus() {},

    addEventListener(tipo, fn) {
      if (!oyentes.has(tipo)) oyentes.set(tipo, []);
      oyentes.get(tipo).push(fn);
    },
    removeEventListener(tipo, fn) {
      const lista = oyentes.get(tipo) || [];
      const i = lista.indexOf(fn);
      if (i >= 0) lista.splice(i, 1);
    },

    /** Para que un test pueda apretar un botón. No existe en el DOM real. */
    _disparar(tipo, evento = {}) {
      for (const fn of oyentes.get(tipo) || []) fn({ target: el, ...evento });
    },
  };

  return el;
}

export function crearDom() {
  // Los elementos nacen al pedirlos y quedan cacheados: dos llamadas al mismo
  // id devuelven el mismo objeto, que es lo que la app da por sentado cuando
  // escribe en uno y después lee del otro.
  const porId = new Map();
  const oyentesDoc = new Map();

  const cuerpo = crearElemento("body");

  const document = {
    visibilityState: "visible",
    body: cuerpo,

    getElementById(id) {
      if (!porId.has(id)) porId.set(id, crearElemento("div"));
      return porId.get(id);
    },
    createElement: (etiqueta) => crearElemento(etiqueta),
    createElementNS: (_ns, etiqueta) => crearElemento(etiqueta),
    querySelectorAll: () => [],
    querySelector: () => null,

    addEventListener(tipo, fn) {
      if (!oyentesDoc.has(tipo)) oyentesDoc.set(tipo, []);
      oyentesDoc.get(tipo).push(fn);
    },
    dispatchEvent(evento) {
      for (const fn of oyentesDoc.get(evento.type) || []) fn(evento);
      return true;
    },
  };

  class CustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }

  return {
    document,
    CustomEvent,
    // Nav mantiene una entrada centinela en el historial cuando no corre como
    // app nativa. No hay nada que verificar acá, pero tiene que existir.
    history: { pushState() {}, back() {} },
    cuerpo,
    /** El elemento cacheado de un id, para que los tests puedan mirarlo. */
    porId: (id) => porId.get(id) || null,
  };
}
