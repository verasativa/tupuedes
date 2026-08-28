"use strict";

/* ------------------------------------------------------------------ *
 * Perfil de usuario y estimación de gasto energético
 *
 * Va aparte de app.js porque es la única parte del código que habla de
 * fisiología y no de la máquina de estados del entrenamiento.
 *
 * Igual que el resto: se guarda en el teléfono, no viaja a ningún backend.
 * ------------------------------------------------------------------ */

const Profile = (() => {
  const PROFILE_KEY = "cardio.profile";

  /* ---------------------------------------------------------------- *
   * Guardado
   *
   * Se guarda solo en la app, igual que el nombre: en web la puede usar más
   * de una persona y no queremos dejarle el peso y la edad de otro al
   * siguiente que abra el sitio.
   * ---------------------------------------------------------------- */

  function load() {
    try {
      const raw = localStorage.getItem(PROFILE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      console.error("Perfil corrupto", err);
      return null;
    }
  }

  function save(profile) {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
      return true;
    } catch (err) {
      console.error("No se pudo guardar el perfil", err);
      return false;
    }
  }

  /** Año de nacimiento, no edad: la edad se pudre sola con el tiempo. */
  function ageAt(profile, epochSec) {
    if (!profile || !profile.birth_year) return null;
    const year = new Date((epochSec || Date.now() / 1000) * 1000).getFullYear();
    return year - profile.birth_year;
  }

  /* ---------------------------------------------------------------- *
   * Vía vatios: trabajo mecánico medido
   *
   * Si la máquina te da vatios, el gasto no necesita edad, sexo ni perfil
   * hormonal: la potencia *es* la escala metabólica que a la estimación por
   * pulso le falta, y que por eso tiene que rellenar con demografía.
   *
   * kJ mecánicos = W × s / 1000. Para pasar a kcal metabólicas hay que
   * dividir por 4.184 (kJ→kcal) y por la eficiencia bruta, porque la mayor
   * parte de lo que quemas se va en calor y no en mover el volante. De ahí
   * sale la regla clásica del ciclismo de que los kJ de trabajo ≈ las kcal
   * quemadas: 1/4.184/0.23 ≈ 1.04.
   *
   * OJO con el airbike: el 23% es de cicloergómetro de piernas. El airbike
   * suma brazos, que son menos eficientes, así que la eficiencia real es
   * menor y esto SUBESTIMA. Es sesgo sistemático — comparar tus sesiones
   * entre sí sigue siendo válido, el número absoluto está corrido hacia
   * abajo. Y los vatios de estas consolas son estimados, no medidos con
   * celda de carga.
   */
  const GROSS_EFFICIENCY = 0.23;

  function kcalFromWatts(watts, seconds) {
    const kj = (watts * seconds) / 1000;
    return kj / 4.184 / GROSS_EFFICIENCY;
  }

  /**
   * VO₂ sostenido a esa potencia, ecuación de ACSM para cicloergómetro de
   * piernas. No es VO₂max: es lo que consumes *a esos vatios*. Para VO₂max
   * habría que extrapolar a FCmax con un test de varios escalones.
   */
  function vo2AtWatts(watts, weightKg) {
    if (!watts || !weightKg) return null;
    return 7 + (10.8 * watts) / weightKg;
  }

  /* ---------------------------------------------------------------- *
   * Vía pulso: Keytel et al. (2005)
   *
   * Regresión poblacional que estima gasto desde pulso, peso, edad y sexo,
   * validada contra calorimetría indirecta. Error típico individual ~±22%
   * DENTRO de la población donde se ajustó; fuera de ella (en transición,
   * post-menopausia, muy entrenado) el error no es 22%, es desconocido y
   * mayor.
   *
   * El término de sexo no pregunta por identidad ni por sexo asignado: es un
   * sustituto de hemoglobina y masa magra, que es lo que de verdad mueve el
   * cálculo. Por eso el campo es el perfil hormonal *actual*.
   *
   * Y pesa muchísimo: a 155 bpm y 75 kg las dos ecuaciones difieren 55%, más
   * que la banda de error del propio modelo. Para comparar, +10 kg mueve 3%.
   * Ese es el argumento para medirse VO₂max o, mejor, usar vatios.
   *
   * Detalle feo pero real: la ecuación femenina trae coeficiente de peso
   * NEGATIVO (más peso → menos calorías), que es físicamente absurdo y es un
   * artefacto del ajuste. Las dos se ajustaron por separado y no son una la
   * otra desplazada. Por eso, para 'unknown', promediar las dos es un
   * compromiso aritmético y NO un modelo intermedio: la banda que se reporta
   * es la unión de ambas, no un ±22% sobre el promedio.
   * ---------------------------------------------------------------- */

  const KEYTEL_ERROR = 0.22;

  function keytelKcalPerMin(hormonal, hr, weightKg, age) {
    const kjPerMin =
      hormonal === "testosterone"
        ? -55.0969 + 0.6309 * hr + 0.1988 * weightKg + 0.2017 * age
        : -20.4022 + 0.4472 * hr - 0.1263 * weightKg + 0.074 * age;
    return Math.max(0, kjPerMin / 4.184);
  }

  /**
   * Integra la curva de pulso segundo a segundo en vez de usar el pulso
   * promedio: con 1 lectura/s la integración es real y la debilidad queda
   * toda del lado del modelo, no de los datos.
   *
   * Solo cuenta las lecturas sobre el piso verde. Keytel se porta mal a pulso
   * bajo — a 97 bpm te da ~7 kcal/min, que es varias veces el metabolismo
   * basal real — así que aplicarla en reposo sería inventar calorías. En una
   * sesión típica eso deja fuera menos del 4% de las lecturas.
   */
  function keytelSession(readings, floorBpm, hormonal, weightKg, age) {
    let minutes = 0;
    let kcalT = 0;
    let kcalE = 0;

    for (let i = 0; i < readings.length; i++) {
      const bpm = readings[i].bpm;
      if (bpm == null || bpm < floorBpm) continue;

      // Tiempo hasta la lectura siguiente, con techo de 5 s para que un hueco
      // por desconexión no se cuente como esfuerzo sostenido.
      const next = readings[i + 1];
      const dtSec = next ? Math.min(5, (next.t_ms - readings[i].t_ms) / 1000) : 1;
      const dtMin = dtSec / 60;

      minutes += dtMin;
      kcalT += keytelKcalPerMin("testosterone", bpm, weightKg, age) * dtMin;
      kcalE += keytelKcalPerMin("estrogen", bpm, weightKg, age) * dtMin;
    }

    if (hormonal === "testosterone") {
      return { kcal: kcalT, low: kcalT * (1 - KEYTEL_ERROR), high: kcalT * (1 + KEYTEL_ERROR), minutes };
    }
    if (hormonal === "estrogen") {
      return { kcal: kcalE, low: kcalE * (1 - KEYTEL_ERROR), high: kcalE * (1 + KEYTEL_ERROR), minutes };
    }
    // Sin perfil declarado: promedio de las dos, y la banda es la unión de
    // ambas bandas. Ancha a propósito — refleja que no sabemos, en vez de
    // fingir precisión con un punto medio.
    return {
      kcal: (kcalT + kcalE) / 2,
      low: Math.min(kcalT, kcalE) * (1 - KEYTEL_ERROR),
      high: Math.max(kcalT, kcalE) * (1 + KEYTEL_ERROR),
      minutes,
    };
  }


  /* ---------------------------------------------------------------- *
   * Frecuencia cardíaca máxima estimada
   *
   * Tanaka et al. (2001), no la regla de "220 − edad".
   *
   * Tres razones, y la tercera es la que decide:
   *
   * 1. `220 − edad` no viene de ningún ajuste publicado: es una simplificación
   *    de sobremesa que se quedó. Tanaka es un metaanálisis de 351 estudios.
   * 2. Su desviación estándar es menor —~7 bpm contra ~10-12—, y acá el número
   *    se usa como TECHO, o sea como disparador de una alerta. Un techo mal
   *    puesto por 12 bpm o no protege de nada o salta en cada serie.
   * 3. No parte por sexo. Las variantes que sí lo hacen fallan feo: para 44
   *    años, Gulati (206 − 0.88 × edad) da 167 bpm, un pulso que las tres
   *    sesiones grabadas superan en todas sus series. Y además el mismo
   *    argumento de la ecuación de Keytel de más arriba aplica acá: el término
   *    de sexo es un sustituto de otra cosa, no una identidad.
   *
   * Esto es un PUNTO DE PARTIDA para rellenar el formulario, nunca un valor
   * que se aplique solo. La dispersión entre personas es demasiado grande como
   * para que un techo derivado sea seguro sin que alguien lo mire.
   */
  function fcMaxEstimada(edad) {
    if (!edad || edad <= 0) return null;
    return Math.round(208 - 0.7 * edad);
  }

  /* ---------------------------------------------------------------- *
   * Resumen para la pantalla final
   *
   * Devuelve los dos métodos por separado en vez de fundirlos en un número.
   * Fundirlos exigiría inventar cómo se reparte el tiempo sin vatios, y
   * además verlos lado a lado es informativo: si divergen mucho, algo de lo
   * que asumiste (la eficiencia del airbike, tu perfil) no cuadra.
   * ---------------------------------------------------------------- */

  function estimate(session, series, readings) {
    const p = session.profile;
    const out = { watts: null, heart: null, missing: [] };

    const withWatts = series.filter((s) => s.watts != null && s.watts > 0);
    if (withWatts.length) {
      const kcal = withWatts.reduce(
        (acc, s) => acc + kcalFromWatts(s.watts, s.actual_push_sec),
        0
      );
      const kj = withWatts.reduce((acc, s) => acc + (s.watts * s.actual_push_sec) / 1000, 0);
      out.watts = {
        kcal,
        kj,
        seriesCount: withWatts.length,
        totalSeries: series.length,
        // Al alza porque la eficiencia del airbike es menor que el 23% de
        // cicloergómetro; a la baja por la dispersión de las consolas.
        low: kcal * 0.85,
        high: kcal * 1.35,
        vo2: p && p.weight_kg
          ? vo2AtWatts(
              withWatts.reduce((a, s) => a + s.watts, 0) / withWatts.length,
              p.weight_kg
            )
          : null,
      };
    }

    const age = ageAt(p, session.created_at);
    if (!p || !p.weight_kg) out.missing.push("peso");
    if (!age) out.missing.push("año de nacimiento");

    if (p && p.weight_kg && age) {
      out.heart = keytelSession(
        readings,
        session.range_green_max,
        p.hormonal || "unknown",
        p.weight_kg,
        age
      );
      out.heart.hormonal = p.hormonal || "unknown";
    }

    return out;
  }

  return { load, save, ageAt, estimate, kcalFromWatts, vo2AtWatts, keytelKcalPerMin, fcMaxEstimada };
})();
