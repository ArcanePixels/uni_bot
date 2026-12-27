FROM node:22-slim

WORKDIR /app

# Quellcode VOR dem Install, damit die Workspace-Verknuepfung auf die echten
# Dateien zeigt und nicht auf einen aus der Lock-Datei erzeugten Platzhalter.
COPY package.json package-lock.json ./
COPY shared/ ./shared/
COPY api/ ./api/
COPY bot/package.json ./bot/

# --ignore-scripts: better-sqlite3 13.x bringt fertige Binaerdateien fuer alle
# Plattformen mit und braucht kein Build-Skript. npm ci wuerde es wegen der
# mitgelieferten binding.gyp trotzdem kompilieren - was hier scheitert, weil
# das schlanke Image weder Python noch einen C-Compiler hat. Nebenbei laufen so
# beim Bauen gar keine fremden Skripte.
RUN npm ci --omit=dev --ignore-scripts --workspace @allrounder/api --include-workspace-root

ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "api/src/index.js"]
