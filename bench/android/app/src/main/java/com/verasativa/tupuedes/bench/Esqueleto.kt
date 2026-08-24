package com.verasativa.tupuedes.bench

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.util.AttributeSet
import android.view.View

/**
 * El esqueleto sobre la cámara.
 *
 * Está acá porque bench.html dibuja el overlay *durante* la medición (su
 * `extras` viene en "esqueleto sí" por omisión), así que el costo de dibujar
 * está adentro de sus fps. Sin un overlay equivalente del lado nativo la
 * comparación sería contra un banco que hace menos trabajo. Se puede apagar,
 * igual que allá, para aislar la inferencia.
 */
class Esqueleto(ctx: Context, attrs: AttributeSet?) : View(ctx, attrs) {

  // Las mismas conexiones que dibuja bench.html.
  private val CONN = arrayOf(
      11 to 12, 11 to 23, 12 to 24, 23 to 24, 11 to 13, 13 to 15, 12 to 14,
      14 to 16, 23 to 25, 25 to 27, 24 to 26, 26 to 28, 27 to 31, 28 to 32)

  private val pincel = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = 3f * resources.displayMetrics.density
    color = Color.parseColor("#809a9ea6")
  }

  /** Landmarks normalizados [0,1] sobre la imagen ya rotada, o null. */
  private var puntos: List<Pair<Float, Float>>? = null
  private var anchoImg = 0
  private var altoImg = 0
  private var espejo = false

  fun mostrar(p: List<Pair<Float, Float>>?, anchoImg: Int, altoImg: Int, espejo: Boolean) {
    this.puntos = p; this.anchoImg = anchoImg; this.altoImg = altoImg; this.espejo = espejo
    postInvalidateOnAnimation()
  }

  /**
   * Normalizado [0,1] no basta para dibujar encima del preview: la imagen es
   * 720x1280 y la vista 1080x2400, así que mapear x->ancho e y->alto estira el
   * esqueleto y lo despega del cuerpo. `PreviewView` viene en FILL_CENTER, que
   * escala por el lado mayor y recorta el resto centrado; acá se repite esa
   * misma transformación para que las dos capas coincidan.
   */
  override fun onDraw(canvas: Canvas) {
    val p = puntos ?: return
    if (anchoImg <= 0 || altoImg <= 0) return

    val escala = maxOf(width.toFloat() / anchoImg, height.toFloat() / altoImg)
    val dx = (width - anchoImg * escala) / 2f
    val dy = (height - altoImg * escala) / 2f

    val x = { i: Int -> dx + (if (espejo) 1f - p[i].first else p[i].first) * anchoImg * escala }
    val y = { i: Int -> dy + p[i].second * altoImg * escala }
    for ((a, b) in CONN) {
      if (a < p.size && b < p.size) canvas.drawLine(x(a), y(a), x(b), y(b), pincel)
    }
  }
}
