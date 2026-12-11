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

// Último sensor usado, para no pasar por el selector en cada entrenamiento.
const SENSOR_KEY = "cardio.lastSensor";

// How long to scan for the saved strap before giving up. A strap that is on
// advertises several times per second and shows up in well under a second;
// the margin is for one that is still waking up.
const FIND_SAVED_MS = 8000;

// How long Android gets, after connecting, to read the strap's services.
// Measured on the Meilan strap without bonding: about one second.
const SERVICES_MS = 5000;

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

  /**
   * Scans for heart rate sensors until the one with this id shows up.
   * Resolves true when it does, false when `ms` run out.
   *
   * Connecting by id alone is not enough. Android needs to know whether a BLE
   * address is public or random, and it only knows that for a bonded device
   * or one it has seen in a scan since Bluetooth last started. Otherwise it
   * assumes "public". Most straps, the Meilan included, use a random address:
   * the phone then waits for a device that does not exist, and the attempt
   * dies on the plugin's 10 s timeout. Seen in logcat on 2026-12-11:
   * `addr_type=public` and a timeout, then `addr_type=random` and connected
   * in under a second once the picker had scanned.
   */
  function waitUntilSeen(id, ms) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => settle(false), ms);

      function settle(seen) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        BleClient.stopLEScan()
          .catch((err) => console.warn("stopLEScan", err))
          .then(() => resolve(seen));
      }

      BleClient.requestLEScan({ services: [HEART_RATE_SERVICE] }, (result) => {
        if (result.device.deviceId === id) settle(true);
      }).catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  /**
   * Waits until Android has read the strap's services and the heart rate
   * characteristic is among them.
   *
   * BleClient.connect is supposed to guarantee this already. It does not: the
   * plugin resolves connect on any MTU change, including one the strap starts
   * on its own. The Meilan asks for MTU 247 about 35 ms after connecting,
   * while reading the services takes about a second without bonding, so
   * connect resolved with no services and startNotifications failed with
   * "Characteristic not found". Bonding hides the bug, because Android then
   * keeps the services cached and has them before the MTU request arrives.
   */
  async function waitForHeartRate(id, ms) {
    const until = Date.now() + ms;
    for (;;) {
      const services = await BleClient.getServices(id);
      const hr = services.find((s) => s.uuid === HEART_RATE_SERVICE);
      if (hr && hr.characteristics.some((c) => c.uuid === HEART_RATE_MEASUREMENT)) {
        return;
      }
      // Android fills in the whole list at once when discovery ends, so a
      // non-empty list without heart rate is final.
      if (services.length > 0 || Date.now() >= until) {
        throw new Error("Ese sensor no entrega pulso cardíaco.");
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  return {
    isNative,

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
        // No selector, but still a scan: see waitUntilSeen for why the id
        // alone is not enough.
        const seen = await waitUntilSeen(remembered.id, FIND_SAVED_MS);
        if (!seen) {
          throw new Error(`No encuentro ${remembered.name}. ¿Está puesta y encendida?`);
        }
        device = { deviceId: remembered.id, name: remembered.name };
      } else {
        device = await BleClient.requestDevice({
          services: [HEART_RATE_SERVICE],
        });
      }

      // Only a connection already handed to the caller can "drop". A teardown
      // during setup is ours, and the caller learns about it from the throw.
      let ready = false;
      await BleClient.connect(device.deviceId, () => {
        deviceId = null;
        if (ready && onDisconnect) onDisconnect();
      });
      deviceId = device.deviceId;

      try {
        // The connect race in waitForHeartRate is in the Android plugin;
        // Web Bluetooth reads the service itself in startNotifications.
        if (isNative) await waitForHeartRate(device.deviceId, SERVICES_MS);
        await BleClient.startNotifications(
          device.deviceId,
          HEART_RATE_SERVICE,
          HEART_RATE_MEASUREMENT,
          (value) => onBpm(parseHeartRate(value))
        );
      } catch (err) {
        // Without this the strap stayed connected to the phone, silent, until
        // the app went to the background, and Platform kept a deviceId that
        // HR believed did not exist.
        await this.disconnectHeartRate();
        throw err;
      }
      ready = true;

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
      const id = deviceId;
      // Two separate tries: when notifications never started, stopping them
      // throws, and that must not skip the disconnect.
      try {
        await BleClient.stopNotifications(id, HEART_RATE_SERVICE, HEART_RATE_MEASUREMENT);
      } catch (err) {
        console.warn("No había notificaciones que detener", err);
      }
      try {
        await BleClient.disconnect(id);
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
