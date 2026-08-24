package com.verasativa.tupuedes.bench

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.util.Size
import android.view.View
import android.view.WindowManager
import android.widget.ArrayAdapter
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.AspectRatioStrategy
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updateLayoutParams
import com.google.mediapipe.framework.image.BitmapImageBuilder
import com.google.mediapipe.tasks.core.BaseOptions
import com.google.mediapipe.tasks.core.Delegate
import com.google.mediapipe.tasks.vision.core.RunningMode
import com.google.mediapipe.tasks.vision.poselandmarker.PoseLandmarker
import com.verasativa.tupuedes.bench.databinding.ActivityMainBinding
import java.util.concurrent.Executors

/**
 * Banco nativo, contraparte de `bench/bench.html`.
 *
 * Existe para contestar una sola pregunta: los 95 ms de `heavy` y los 51 de
 * `full` del hallazgo 5 se midieron en WebView vía Chrome, y nadie midió lo
 * mismo con MediaPipe Tasks nativo en el mismo teléfono. Sin ese número no se
 * puede decidir si migrar a Kotlin compra inferencia o sólo arregla el guardado.
 *
 * Por eso esto NO cuenta repeticiones ni corre `core/`: medido en el
 * laboratorio, `core/` cuesta 85 µs por cuadro, menos del 1% del presupuesto.
 * Meterlo acá sólo agregaría ruido a lo que se quiere medir.
 *
 * Todo lo que toca MediaPipe corre en `ejecutor`, un único hilo: el delegate de
 * GPU mantiene contexto propio y llamarlo desde hilos distintos lo cae.
 */
class MainActivity : AppCompatActivity() {

  private lateinit var v: ActivityMainBinding

  private val ejecutor = Executors.newSingleThreadExecutor()
  private var proveedor: ProcessCameraProvider? = null

  // Dos modelos vivos a la vez, igual que bench.html: `lite` para el reposo y
  // el elegido para la serie. No es un detalle cosmético — reconstruir heavy
  // costaría ~2 s al abrir la serie, y tener los dos residentes es la huella de
  // memoria real que hay que reproducir para que la comparación valga.
  private var lmReposo: PoseLandmarker? = null
  private var lmTrabajo: PoseLandmarker? = null

  private var etiqueta = ""
  private var ts = 0L
  private var ultimoCuadro = 0L
  private var ultimoPintado = 0L

  private var medicion: Medicion? = null
  private var midiendoHasta = 0L

  // Bitmaps reusados entre cuadros. Con `toBitmap()` + `createBitmap` rotado
  // eran dos asignaciones de 3.7 MB por cuadro: a 10 fps, ~74 MB/s de basura.
  // Esa presión de GC no sólo cuesta en la línea de conversión, contamina la
  // de inferencia, que es la que se quiere medir limpia.
  private var bmpCrudo: Bitmap? = null
  private var bmpDerecho: Bitmap? = null
  private var lienzo: Canvas? = null
  private val matriz = Matrix()

  override fun onCreate(estado: Bundle?) {
    super.onCreate(estado)
    v = ActivityMainBinding.inflate(layoutInflater)
    setContentView(v.root)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

    opciones(v.spModelo, listOf("lite", "full", "heavy"), 2)
    opciones(v.spDelegate, listOf("GPU", "CPU"), 0)
    opciones(v.spRes, listOf("720p", "480p"), 0)
    opciones(v.spOverlay, listOf("esqueleto", "sin overlay"), 0)

    // El engranaje flota sobre la cámara, que va a sangre: sin correrlo por
    // debajo de la barra de estado el toque se lo come el sistema y no hay
    // forma de reabrir el panel una vez cerrado.
    //
    // La guarda del `if` no es cosmética: `updateLayoutParams` pide layout, el
    // layout vuelve a despachar insets, y sin ella eso es un bucle infinito que
    // deja el hilo de UI sin quedar nunca ocioso. Se siente como app colgada.
    ViewCompat.setOnApplyWindowInsetsListener(v.btPanel) { vista, insets ->
      val quiere = insets.getInsets(WindowInsetsCompat.Type.systemBars()).top + 12
      val lp = vista.layoutParams as android.widget.FrameLayout.LayoutParams
      if (lp.topMargin != quiere) {
        lp.topMargin = quiere
        vista.layoutParams = lp
      }
      insets
    }

    v.btArrancar.setOnClickListener { pedirPermisoYArrancar() }
    v.btDetener.setOnClickListener { detener() }
    // Alterna, no sólo abre: con el panel arriba el engranaje queda encima y
    // tocarlo de nuevo no hacía nada, que se lee como que el botón se perdió.
    v.btPanel.setOnClickListener {
      v.panel.visibility = if (v.panel.visibility == View.VISIBLE) View.GONE else View.VISIBLE
    }
    v.btMedir.setOnClickListener {
      if (lmTrabajo == null) { v.stats.text = "arrancá la cámara primero"; return@setOnClickListener }
      medicion = Medicion(etiqueta)
      midiendoHasta = SystemClock.elapsedRealtime() + 60_000
      v.panel.visibility = View.GONE
    }
  }

  private fun opciones(sp: android.widget.Spinner, items: List<String>, sel: Int) {
    sp.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, items)
    sp.setSelection(sel)
  }

  // ---------------------------------------------------------------- cámara

  private fun pedirPermisoYArrancar() {
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA)
        != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), 1)
    } else arrancar()
  }

  override fun onRequestPermissionsResult(code: Int, permisos: Array<out String>, res: IntArray) {
    super.onRequestPermissionsResult(code, permisos, res)
    if (code == 1 && res.firstOrNull() == PackageManager.PERMISSION_GRANTED) arrancar()
    else v.stats.text = "sin permiso de cámara"
  }

  private fun arrancar() {
    val modelo = v.spModelo.selectedItem as String
    val delegate = if (v.spDelegate.selectedItem as String == "GPU") Delegate.GPU else Delegate.CPU
    val res = if (v.spRes.selectedItem as String == "720p") Size(1280, 720) else Size(854, 480)
    etiqueta = "$modelo/${v.spDelegate.selectedItem}/${(v.spRes.selectedItem as String).dropLast(1)}p"

    v.btArrancar.text = "cargando…"
    val futuro = ProcessCameraProvider.getInstance(this)
    futuro.addListener({
      try {
        val cp = futuro.get().also { proveedor = it }
        cp.unbindAll()

        val preview = Preview.Builder().build()
            .also { it.surfaceProvider = v.preview.surfaceProvider }

        val analisis = ImageAnalysis.Builder()
            // RGBA_8888 en vez de YUV: el paso a Bitmap es una copia y no una
            // conversión de espacio de color, que es la forma de que el costo
            // de acarreo no se coma la medición de la inferencia.
            .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888)
            .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
            .setResolutionSelector(ResolutionSelector.Builder()
                .setResolutionStrategy(ResolutionStrategy(
                    res, ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
                .setAspectRatioStrategy(AspectRatioStrategy.RATIO_16_9_FALLBACK_AUTO_STRATEGY)
                .build())
            .build()
        analisis.setAnalyzer(ejecutor, ::analizar)

        cp.bindToLifecycle(this, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analisis)
        v.preview.visibility = View.VISIBLE

        // Crear los landmarkers en el MISMO hilo donde después se los invoca.
        ejecutor.execute {
          try {
            cerrarModelos()
            lmReposo = crear("lite", delegate)
            lmTrabajo = crear(modelo, delegate)
            runOnUiThread {
              v.btArrancar.text = "Reiniciar cámara"
              v.panel.visibility = View.GONE
              v.stats.text = "listo · $etiqueta"
            }
          } catch (e: Throwable) {
            runOnUiThread { v.stats.text = "ERROR modelo: ${e.message}"; v.btArrancar.text = "Arrancar cámara" }
          }
        }
      } catch (e: Throwable) {
        v.stats.text = "ERROR cámara: ${e.message}"
        v.btArrancar.text = "Arrancar cámara"
      }
    }, ContextCompat.getMainExecutor(this))
  }

  private fun crear(modelo: String, delegate: Delegate): PoseLandmarker =
      PoseLandmarker.createFromOptions(this, PoseLandmarker.PoseLandmarkerOptions.builder()
          .setBaseOptions(BaseOptions.builder()
              .setModelAssetPath("pose_landmarker_$modelo.task")
              .setDelegate(delegate)
              .build())
          .setRunningMode(RunningMode.VIDEO)
          .setNumPoses(1)
          .build())

  // -------------------------------------------------------------- medición

  private fun analizar(imagen: ImageProxy) {
    val trabajo = lmTrabajo
    if (trabajo == null) { imagen.close(); return }

    val ahora = SystemClock.elapsedRealtime()
    val midiendo = midiendoHasta > 0

    // En reposo basta muestrear lento, igual que bench.html: el gesto se
    // sostiene 1.5 s y así el teléfono no gasta durante los descansos, que son
    // la mayor parte de la sesión. Durante la medición no hay límite, y corre
    // el modelo del selector aunque no haya serie abierta — medir en reposo
    // daría `lite` a 5 fps y no lo que se quiere medir.
    if (!midiendo && ahora - ultimoCuadro < 200) { imagen.close(); return }
    ultimoCuadro = ahora

    val lm = if (midiendo) trabajo else (lmReposo ?: trabajo)
    val rot = imagen.imageInfo.rotationDegrees

    try {
      val t0 = System.nanoTime()
      // La rotación se hace acá y NO con `ImageProcessingOptions`. Delegándola,
      // los landmarks vuelven en un espacio de coordenadas que no es el que uno
      // supone y el esqueleto sale girado 90°. Rotando el bitmap primero, la
      // imagen que ve el modelo ya está derecha y los landmarks caen donde
      // corresponde, sin ambigüedad. El costo va en `conversión`, que se
      // reporta aparte justamente para que no contamine la inferencia.
      val bmp = aBitmapDerecho(imagen, rot)
      val mp = BitmapImageBuilder(bmp).build()
      val t1 = System.nanoTime()

      ts = maxOf(ahora, ts + 1)
      val res = lm.detectForVideo(mp, ts)
      val t2 = System.nanoTime()

      val convMs = (t1 - t0) / 1e6
      val infMs = (t2 - t1) / 1e6

      if (v.spOverlay.selectedItem as String == "esqueleto") {
        val pts = res.landmarks().firstOrNull()?.map { it.x() to it.y() }
        // Cámara frontal: el PreviewView espeja, así que el esqueleto también.
        v.overlay.mostrar(pts, bmp.width, bmp.height, espejo = true)
      }

      val m = medicion
      if (m == null) {
        // En reposo también se informa, igual que bench.html: sin esto no hay
        // forma de saber si el bucle está vivo antes de comprometer 60 s.
        if (ahora - ultimoPintado > 250) {
          ultimoPintado = ahora
          val n = res.landmarks().firstOrNull()?.size ?: 0
          val linea = "reposo · $etiqueta  ·  %.0f ms inferencia  %.1f ms conversión  %d landmarks"
              .format(infMs, convMs, n)
          // A logcat también: con la cámara viva el overlay repinta sin parar y
          // no hay forma de leer la pantalla por `uiautomator`.
          Log.i("bench60", linea)
          runOnUiThread { v.stats.text = linea }
        }
      } else {
        m.cuadro(t0, convMs, infMs)
        if (ahora > midiendoHasta) {
          val informe = m.informe()
          // También a logcat: `adb logcat -s bench60` evita depender de una
          // foto de la pantalla, igual que el console.log de bench.html.
          Log.i("bench60", informe.replace("\n", " | "))
          midiendoHasta = 0; medicion = null
          runOnUiThread {
            v.res60.text = informe
            v.res60.visibility = View.VISIBLE
            v.panel.visibility = View.VISIBLE
          }
        } else if (ahora - ultimoPintado > 250) {
          ultimoPintado = ahora
          val quedan = ((midiendoHasta - ahora) / 1000) + 1
          runOnUiThread {
            v.stats.text = "midiendo $etiqueta…  $quedan s  (${m.cuadros} muestras)  " +
                "%.1f fps  %.0f ms".format(m.fpsActual(), m.infActual())
          }
        }
      }
    } catch (e: Throwable) {
      runOnUiThread { v.stats.text = "ERROR inferencia: ${e.message}" }
    } finally {
      imagen.close()
    }
  }

  // ----------------------------------------------------------------- cierre

  private fun detener() {
    proveedor?.unbindAll()
    v.preview.visibility = View.INVISIBLE
    v.overlay.mostrar(null, 0, 0, false)
    midiendoHasta = 0; medicion = null
    ejecutor.execute { cerrarModelos() }
    v.stats.text = "cámara detenida"
    v.btArrancar.text = "Arrancar cámara"
    v.panel.visibility = View.VISIBLE
  }

  /**
   * `ImageProxy` (RGBA_8888, orientación del sensor) a un bitmap ya derecho,
   * sin asignar nada después del primer cuadro.
   *
   * El buffer viene con `rowStride` que puede exceder el ancho útil, así que el
   * bitmap crudo se dimensiona por el stride y el relleno se recorta con el
   * `clipRect`, que se aplica en coordenadas de origen: dibujar el bitmap
   * entero metería esas columnas de basura dentro de la imagen rotada.
   */
  private fun aBitmapDerecho(imagen: ImageProxy, grados: Int): Bitmap {
    val plano = imagen.planes[0]
    val anchoBuf = plano.rowStride / plano.pixelStride
    val w = imagen.width
    val h = imagen.height

    var crudo = bmpCrudo
    if (crudo == null || crudo.width != anchoBuf || crudo.height != h) {
      crudo = Bitmap.createBitmap(anchoBuf, h, Bitmap.Config.ARGB_8888)
      bmpCrudo = crudo
    }
    plano.buffer.rewind()
    crudo.copyPixelsFromBuffer(plano.buffer)

    val destW = if (grados % 180 == 0) w else h
    val destH = if (grados % 180 == 0) h else w
    var derecho = bmpDerecho
    if (derecho == null || derecho.width != destW || derecho.height != destH) {
      derecho = Bitmap.createBitmap(destW, destH, Bitmap.Config.ARGB_8888)
      bmpDerecho = derecho
      lienzo = Canvas(derecho)
    }

    matriz.reset()
    matriz.postRotate(grados.toFloat())
    when (grados) {                       // dejar el resultado dentro del destino
      90 -> matriz.postTranslate(h.toFloat(), 0f)
      180 -> matriz.postTranslate(w.toFloat(), h.toFloat())
      270 -> matriz.postTranslate(0f, w.toFloat())
    }

    val c = lienzo!!
    c.save()
    c.concat(matriz)
    c.clipRect(0, 0, w, h)
    c.drawBitmap(crudo, 0f, 0f, null)
    c.restore()
    return derecho
  }

  /** Siempre en `ejecutor`: cerrar un landmarker de GPU desde otro hilo cae. */
  private fun cerrarModelos() {
    lmReposo?.close(); lmReposo = null
    lmTrabajo?.close(); lmTrabajo = null
  }

  override fun onDestroy() {
    super.onDestroy()
    proveedor?.unbindAll()
    ejecutor.execute { cerrarModelos() }
    ejecutor.shutdown()
  }
}
