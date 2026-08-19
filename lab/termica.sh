#!/usr/bin/env bash
# Registra térmica y batería del teléfono durante una sesión, por adb.
# Sólo sirve con el cable puesto: dentro de la app estos datos no son accesibles.
# Uso: lab/termica.sh salida.csv [segundos_entre_muestras]
OUT="${1:-termica.csv}"; INT="${2:-10}"
echo "t_iso,thermal_status,skin_c,tpu_c,bateria_c,bateria_pct" > "$OUT"
echo "registrando en $OUT cada ${INT}s — Ctrl-C para parar"
while true; do
  D=$(adb shell dumpsys thermalservice 2>/dev/null)
  ST=$(echo "$D" | grep -m1 "Thermal Status:" | awk '{print $3}')
  SKIN=$(echo "$D" | grep -m1 "VIRTUAL-SKIN" | sed 's/.*mValue=\([0-9.]*\).*/\1/')
  TPU=$(echo "$D" | grep -m1 "mName=TPU" | sed 's/.*mValue=\([0-9.]*\).*/\1/')
  B=$(adb shell dumpsys battery 2>/dev/null)
  BT=$(echo "$B" | grep -m1 "temperature:" | awk '{print $2/10}')
  BL=$(echo "$B" | grep -m1 "level:" | awk '{print $2}')
  echo "$(date -Iseconds),$ST,$SKIN,$TPU,$BT,$BL" >> "$OUT"
  sleep "$INT"
done
