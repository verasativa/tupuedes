package com.verasativa.tupuedes.bench

/**
 * Acumulador de la medición de 60 s.
 *
 * La estadística es un calco deliberado de la de `bench/bench.html`, incluso
 * donde no es la que uno elegiría de cero: los fps se promedian sobre una
 * ventana móvil de 30 antes de guardarse, y el percentil es el índice truncado
 * sin interpolar. Comparar contra los 95 ms / 10.2 fps del hallazgo 5 sólo
 * significa algo si los dos lados calculan igual, así que acá manda la
 * comparabilidad y no la pulcritud.
 *
 * Lo único que se agrega respecto del banco web es `conv`: el costo de pasar
 * el `ImageProxy` de CameraX a `MPImage`. En el WebView ese paso no existe
 * —el elemento `<video>` va directo a la GPU— así que sumarlo dentro de la
 * inferencia inflaría el número nativo y arruinaría justo la comparación que
 * se quiere hacer. Va medido y reportado aparte.
 */
class Medicion(private val etiqueta: String) {

  private val VENTANA = 30

  private val fpsWin = ArrayDeque<Double>()
  private val infWin = ArrayDeque<Double>()

  private val muestrasFps = ArrayList<Double>()
  private val muestrasInf = ArrayList<Double>()
  private val muestrasConv = ArrayList<Double>()

  private var ultimoT0 = 0L
  var cuadros = 0; private set

  /**
   * @param t0Ns instante de inicio del cuadro (antes de la conversión)
   * @param convMs milisegundos de ImageProxy -> MPImage
   * @param infMs milisegundos de detectForVideo
   */
  fun cuadro(t0Ns: Long, convMs: Double, infMs: Double) {
    infWin.addLast(infMs); if (infWin.size > VENTANA) infWin.removeFirst()
    if (ultimoT0 != 0L) {
      val dt = (t0Ns - ultimoT0) / 1_000_000.0
      if (dt > 0) { fpsWin.addLast(1000.0 / dt); if (fpsWin.size > VENTANA) fpsWin.removeFirst() }
    }
    ultimoT0 = t0Ns

    muestrasInf.add(infMs)
    muestrasConv.add(convMs)
    muestrasFps.add(media(fpsWin))
    cuadros++
  }

  fun fpsActual(): Double = media(fpsWin)
  fun infActual(): Double = media(infWin)

  /** El informe, con el mismo formato exacto que imprime bench.html. */
  fun informe(): String {
    if (muestrasInf.isEmpty()) return "sin muestras"
    val n = minOf(60, muestrasFps.size / 3).coerceAtLeast(1)
    val primero = media(muestrasFps.take(n))
    val ultimo = media(muestrasFps.takeLast(n))
    val caida = if (primero > 0) 100 * (1 - ultimo / primero) else 0.0
    return "60s [$etiqueta]\n" +
        "inferencia  %.0f ms mediana   %.0f ms p95\n".format(q(muestrasInf, 50), q(muestrasInf, 95)) +
        "fps  media %.1f   peor10%% %.1f\n".format(media(muestrasFps), q(muestrasFps, 10)) +
        "deriva  %.1f -> %.1f (caída %.0f%%)\n".format(primero, ultimo, caida) +
        "conversión  %.1f ms mediana  (no existe en WebView)".format(q(muestrasConv, 50))
  }

  private fun media(a: Collection<Double>): Double =
      if (a.isEmpty()) 0.0 else a.filter { it.isFinite() }.let {
        if (it.isEmpty()) 0.0 else it.sum() / it.size
      }

  /** Índice truncado, sin interpolar: el mismo `q` de bench.html. */
  private fun q(a: List<Double>, p: Int): Double {
    val b = a.filter { it.isFinite() }.sorted()
    if (b.isEmpty()) return Double.NaN
    return b[minOf(b.size - 1, (p / 100.0 * b.size).toInt())]
  }
}
