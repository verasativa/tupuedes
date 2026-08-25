# Los modelos de pose dejaron de estar versionados (ver app/.gitignore), y el
# `COPY frontend/` de abajo copia lo que hay en el repo: sin esta etapa la
# imagen web quedaría sin `.task` y reps no arrancaría. Node está acá sólo para
# correr el mismo script que usa el build de Android — un único descargador con
# un único lockfile, en vez de dos implementaciones que se desincronizan.
FROM node:25-slim AS modelos
WORKDIR /app
COPY scripts/modelos.mjs ./scripts/
COPY models.lock.json ./
RUN node scripts/modelos.mjs

FROM python:3.12-slim

WORKDIR /app

COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY backend/main.py .
COPY frontend/ ./frontend/
COPY --from=modelos /app/frontend/models/ ./frontend/models/

ENV DB_PATH=/data/bpm.db
VOLUME ["/data"]

EXPOSE 8000

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
