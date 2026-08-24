"use strict";

/* ------------------------------------------------------------------ *
 * Capa de plataforma
 *
 * Aísla del resto de la app las dos únicas cosas que cambian entre correr
 * como web (cardio.chiloe.org) y como app Android (Capacitor): el acceso al
 * sensor BLE y el mantener la pantalla encendida.
 *
 * No hay dos implementaciones acá. Los plugins de Capacitor ya despachan
 * solos: en Android usan el stack BLE nativo, y en un navegador caen a
 * Web Bluetooth / Screen Wake Lock, que es exactamente lo que la app hacía
 * antes. Por eso la versión web se comporta igual que siempre.
 *
 * Los tres <script> de vendor/ son los builds IIFE de los plugins, copiados
 * por `npm run vendor`. Se cargan como globales para no meter un bundler:
 * el frontend sigue sin build step.
 * ------------------------------------------------------------------ */

const HEART_RATE_SERVICE = "0000180d-0000-1000-8000-00805f9b34fb";
const HEART_RATE_MEASUREMENT = "00002a37-0000-1000-8000-00805f9b34fb";

// Corriendo como app, el origin es https://localhost y "/api" no resuelve a
// nada: hay que apuntar al backend por URL absoluta. En web queda relativo,
// detrás del mismo nginx, igual que antes.
const NATIVE_API_ORIGIN = "https://cardio.chiloe.org";

// Último sensor usado, para no pasar por el selector en cada entrenamiento.
const SENSOR_KEY = "cardio.lastSensor";

const Platform = (() => {
  const cap = window.Capacitor;
  const isNative = Boolean(cap && cap.isNativePlatform && cap.isNativePlatform());

  const ble = window.capacitorCommunityBluetoothLe;
  const keepAwakePlugin = window.capacitorKeepAwake;

  if (!ble) {
    console.error(
      "Falta vendor/bluetooth-le.js. Corre `npm run vendor` y vuelve a desplegar."
    );
  }

  const BleClient = ble && ble.BleClient;
  const KeepAwake = keepAwakePlugin && keepAwakePlugin.KeepAwake;

  let deviceId = null;
  let initialized = false;

  /**
   * Perfil Heart Rate estándar (0x2A37): el bit 0 del byte de flags dice si
   * el pulso viene en 8 o en 16 bits.
   */
  function parseHeartRate(dataView) {
    const flags = dataView.getUint8(0);
    const rate16Bits = flags & 0x1;
    return rate16Bits ? dataView.getUint16(1, true) : dataView.getUint8(1);
  }

  function savedSensor() {
    try {
      return JSON.parse(localStorage.getItem(SENSOR_KEY) || "null");
    } catch {
      return null;
    }
  }

  return {
    isNative,

    // Base del API según dónde estemos corriendo.
    apiBase: isNative ? `${NATIVE_API_ORIGIN}/api` : "/api",

    /**
     * El sensor recordado, o null. Solo en la app: en web, Web Bluetooth no
     * permite reconectar por id sin volver a pasar por el selector, así que
     * ahí siempre se elige a mano como antes.
     */
    savedSensor() {
      return isNative ? savedSensor() : null;
    },

    forgetSensor() {
      localStorage.removeItem(SENSOR_KEY);
    },

    /**
     * Conecta a un sensor y se suscribe a sus notificaciones. Resuelve con el
     * nombre del dispositivo; lanza si el usuario cancela o falla la conexión,
     * para que la pantalla de conexión muestre el error.
     *
     * onBpm(bpm)     — una lectura nueva, ya parseada a número.
     * onDisconnect() — el sensor se cayó (fuera de rango, batería, etc).
     * useSaved       — reconectar directo al último sensor, sin selector.
     */
    async connectHeartRate({ onBpm, onDisconnect, useSaved = false }) {
      if (!BleClient) throw new Error("Soporte Bluetooth no disponible.");

      // Si ya había una conexión viva la soltamos antes de abrir otra. Sin
      // esto, dos llamadas dejaban dos suscripciones de notificaciones sobre el
      // mismo dispositivo y cada latido llegaba duplicado. Quien decide si hay
      // que reconectar o no es HR; acá sólo nos aseguramos de no apilar.
      if (deviceId) await this.disconnectHeartRate();

      if (!initialized) {
        // androidNeverForLocation evita pedir permiso de ubicación en
        // Android 12+: solo escaneamos por servicio, no geolocalizamos.
        await BleClient.initialize({ androidNeverForLocation: true });
        initialized = true;
      }

      let device = null;
      const remembered = useSaved && isNative ? savedSensor() : null;

      if (remembered) {
        // En Android se puede conectar directo por deviceId, sin escanear.
        device = { deviceId: remembered.id, name: remembered.name };
      } else {
        device = await BleClient.requestDevice({
          services: [HEART_RATE_SERVICE],
        });
      }

      await BleClient.connect(device.deviceId, () => {
        deviceId = null;
        if (onDisconnect) onDisconnect();
      });
      deviceId = device.deviceId;

      await BleClient.startNotifications(
        device.deviceId,
        HEART_RATE_SERVICE,
        HEART_RATE_MEASUREMENT,
        (value) => onBpm(parseHeartRate(value))
      );

      const name = device.name || "sensor";
      if (isNative) {
        localStorage.setItem(
          SENSOR_KEY,
          JSON.stringify({ id: device.deviceId, name })
        );
      }
      return name;
    },

    async disconnectHeartRate() {
      if (!BleClient || !deviceId) return;
      try {
        await BleClient.stopNotifications(
          deviceId,
          HEART_RATE_SERVICE,
          HEART_RATE_MEASUREMENT
        );
        await BleClient.disconnect(deviceId);
      } catch (err) {
        console.error("Error al desconectar el sensor", err);
      }
      deviceId = null;
    },

    /**
     * En Android el plugin usa un flag nativo de ventana, que no se pierde al
     * cambiar de app. En web es el Screen Wake Lock, que sí se pierde al
     * minimizar o bloquear: por eso app.js lo repide en cada visibilitychange.
     */
    async keepAwake() {
      if (!KeepAwake) return;
      try {
        await KeepAwake.keepAwake();
      } catch (err) {
        console.error("No se pudo mantener la pantalla encendida", err);
      }
    },

    async allowSleep() {
      if (!KeepAwake) return;
      try {
        await KeepAwake.allowSleep();
      } catch (err) {
        console.error("No se pudo liberar el bloqueo de pantalla", err);
      }
    },

    /**
     * Saca el historial del teléfono. En la app escribe el JSON a un archivo y
     * abre la hoja de compartir de Android (mail, Drive, lo que sea). En web
     * cae a una descarga normal del navegador.
     *
     * Devuelve el nombre del archivo para poder mostrarlo.
     */
    async exportJSON(filename, json) {
      const text = JSON.stringify(json, null, 2);

      if (!isNative) {
        const url = URL.createObjectURL(
          new Blob([text], { type: "application/json" })
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        return filename;
      }

      const fs = window.capacitorFilesystemPluginCapacitor;
      const sh = window.capacitorShare;
      if (!fs || !sh) throw new Error("Plugins de exportación no disponibles.");

      // Cache en vez de Documents: es de la app, no necesita permiso de
      // almacenamiento, y el archivo es efímero (ya se compartió).
      const res = await fs.Filesystem.writeFile({
        path: filename,
        data: text,
        directory: fs.Directory.Cache,
        encoding: fs.Encoding.UTF8,
      });

      await sh.Share.share({
        title: "Historial BPM Dash",
        url: res.uri,
        dialogTitle: "Exportar historial",
      });
      return filename;
    },
  };
})();
