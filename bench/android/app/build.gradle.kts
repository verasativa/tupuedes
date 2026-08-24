plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "com.verasativa.tupuedes.bench"
  compileSdk = 36

  defaultConfig {
    // Distinto del de la app (com.verasativa.tupuedes) a propósito: el banco
    // tiene que poder convivir instalado junto a ella en el mismo teléfono.
    applicationId = "com.verasativa.tupuedes.bench"
    minSdk = 26
    targetSdk = 36
    versionCode = 1
    versionName = "0.1.0"

    // Sólo arm64: el teléfono a medir es un Pixel 6a. Con las cuatro ABIs de
    // MediaPipe el APK son 100 MB y la instalación por USB se hace eterna.
    ndk { abiFilters += "arm64-v8a" }
  }

  // Los .task se leen por mmap desde el APK; comprimidos, MediaPipe no los abre.
  androidResources { noCompress += "task" }

  // Los modelos no se copian: se toman de bench/models/, los mismos que sirve
  // bench.html. Duplicarlos serían 45 MB más y dos verdades sobre qué se midió.
  sourceSets["main"].assets.srcDirs("src/main/assets", "../../models")

  buildTypes {
    // El banco se mide en release: en debug el intérprete y las comprobaciones
    // extra de ART falsean justo lo que se está midiendo.
    release {
      isMinifyEnabled = false
      signingConfig = signingConfigs.getByName("debug")
    }
  }

  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
  buildFeatures { viewBinding = true }
}

dependencies {
  implementation("androidx.core:core-ktx:1.17.0")
  implementation("androidx.appcompat:appcompat:1.7.1")
  implementation("androidx.constraintlayout:constraintlayout:2.2.1")
  implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.4")

  val camerax = "1.5.3"
  implementation("androidx.camera:camera-core:$camerax")
  implementation("androidx.camera:camera-camera2:$camerax")
  implementation("androidx.camera:camera-lifecycle:$camerax")
  implementation("androidx.camera:camera-view:$camerax")

  // 1.0.0 en Android contra ^1.0.1 del `@mediapipe/tasks-vision` que usa
  // bench.html: misma generación del runtime, que es lo que hace comparable
  // la medición.
  implementation("com.google.mediapipe:tasks-vision:1.0.0")
}
